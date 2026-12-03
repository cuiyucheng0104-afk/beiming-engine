#!/usr/bin/env python3
"""Deterministic 48 kHz 16-bit stereo procedural soundtrack synthesizer for Beiming 33 styles.

Pure Python stdlib + ffmpeg two-pass loudnorm mastering (-14 LUFS, True Peak <= -1.2 dBFS, exact 10.000s).
"""
from __future__ import annotations

import argparse
import array
import hashlib
import json
import math
import os
import random
import re
import struct
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

SR = 48000
TWO_PI = math.tau
LUT_SIZE = 4096
LUT_MASK = LUT_SIZE - 1
SIN_LUT = [math.sin(TWO_PI * i / LUT_SIZE) for i in range(LUT_SIZE)]


def midi_hz(note: float) -> float:
    return 440.0 * (2.0 ** ((note - 69.0) / 12.0))


def make_seed(style: str, cluster: str, fps: float) -> int:
    digest = hashlib.sha256(f"beiming-style-audio:v1:{style}:{cluster}:{fps:.2f}".encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big")


def pan_gains(pan: float) -> tuple[float, float]:
    p = max(-1.0, min(1.0, pan))
    ang = (p + 1.0) * (math.pi * 0.25)
    return math.cos(ang), math.sin(ang)


def add_note(
    left: array.array,
    right: array.array,
    start_s: float,
    dur_s: float,
    freq: float,
    amp: float,
    pan: float = 0.0,
    timbre: str = "marimba",
    attack_s: float = 0.008,
    decay_k: float = 4.5,
    glide_ratio: float = 1.0,
) -> None:
    """Synthesize a single musical note with rich timbre directly into stereo buffers."""
    n_total = len(left)
    i0 = max(0, int(start_s * SR))
    n = int(dur_s * SR)
    i1 = min(n_total, i0 + n)
    if i1 <= i0 or amp <= 0.0:
        return
    gl, gr = pan_gains(pan)
    gl *= amp
    gr *= amp
    atk = max(1, int(attack_s * SR))
    inv_sr = 1.0 / SR
    inv_dur = 1.0 / max(1, n)
    phase = 0.0
    phase2 = 0.0
    phase3 = 0.0
    sin_lut = SIN_LUT
    lut_scale = LUT_SIZE / TWO_PI
    mask = LUT_MASK
    exp = math.exp

    for k in range(i1 - i0):
        t = k * inv_sr
        u = k * inv_dur
        f_cur = freq * (1.0 + (glide_ratio - 1.0) * u)
        inc = f_cur * TWO_PI * inv_sr
        phase += inc
        if timbre == "marimba":
            phase2 += inc * 3.98
            phase3 += inc * 9.2
            env = (k / atk if k < atk else 1.0) * exp(-decay_k * t) * (1.0 - u * u * 0.25)
            v = (
                sin_lut[int(phase * lut_scale) & mask] * 0.78
                + sin_lut[int(phase2 * lut_scale) & mask] * 0.18 * exp(-10.0 * t)
                + sin_lut[int(phase3 * lut_scale) & mask] * 0.08 * exp(-28.0 * t)
            )
        elif timbre == "bell":
            phase2 += inc * 2.756
            phase3 += inc * 5.404
            env = (k / atk if k < atk else 1.0) * exp(-decay_k * t)
            v = (
                sin_lut[int(phase * lut_scale) & mask] * 0.65
                + sin_lut[int(phase2 * lut_scale) & mask] * 0.25 * exp(-2.2 * t)
                + sin_lut[int(phase3 * lut_scale) & mask] * 0.14 * exp(-5.0 * t)
            )
        elif timbre == "rhodes":
            phase2 += inc * 2.0
            phase3 += inc * 3.0
            env = (k / atk if k < atk else 1.0) * exp(-decay_k * t) * (1.0 - 0.35 * u)
            v = (
                sin_lut[int(phase * lut_scale) & mask] * 0.72
                + sin_lut[int(phase2 * lut_scale) & mask] * 0.22 * exp(-3.5 * t)
                + sin_lut[int(phase3 * lut_scale) & mask] * 0.08 * exp(-8.0 * t)
            )
        elif timbre == "pluck":
            phase2 += inc * 2.0
            phase3 += inc * 3.01
            env = (k / atk if k < atk else 1.0) * exp(-decay_k * t)
            v = (
                sin_lut[int(phase * lut_scale) & mask] * 0.56
                + sin_lut[int(phase2 * lut_scale) & mask] * 0.28 * exp(-6.0 * t)
                + sin_lut[int(phase3 * lut_scale) & mask] * 0.16 * exp(-12.0 * t)
            )
        elif timbre == "pulse":
            env = (k / atk if k < atk else 1.0) * exp(-decay_k * t) * (1.0 - u * 0.4)
            s1 = sin_lut[int(phase * lut_scale) & mask]
            s3 = sin_lut[int(phase * 3.0 * lut_scale) & mask]
            s5 = sin_lut[int(phase * 5.0 * lut_scale) & mask]
            v = s1 * 0.68 + s3 * 0.22 + s5 * 0.10
        elif timbre == "fm_scope":
            phase2 += inc * 2.0
            mod = sin_lut[int(phase2 * lut_scale) & mask] * (1.8 * exp(-2.8 * t) + 0.35)
            env = (k / atk if k < atk else 1.0) * exp(-decay_k * t) * (1.0 - u * 0.2)
            v = sin_lut[int((phase + mod) * lut_scale) & mask]
        elif timbre == "sonar":
            phase2 += inc * 1.5
            env = (k / atk if k < atk else 1.0) * exp(-decay_k * t)
            v = (
                sin_lut[int(phase * lut_scale) & mask] * 0.85
                + sin_lut[int(phase2 * lut_scale) & mask] * 0.15 * exp(-4.0 * t)
            )
        else:
            env = (k / atk if k < atk else 1.0) * exp(-decay_k * t)
            v = sin_lut[int(phase * lut_scale) & mask]
        val = v * env
        idx = i0 + k
        left[idx] += val * gl
        right[idx] += val * gr


def add_pad(
    left: array.array,
    right: array.array,
    start_s: float,
    dur_s: float,
    freqs: list[float],
    amp: float,
    detune: float = 0.003,
    lfo_hz: float = 0.25,
) -> None:
    """Warm slowly breathing stereo harmonic pad."""
    n_total = len(left)
    i0 = max(0, int(start_s * SR))
    n = int(dur_s * SR)
    i1 = min(n_total, i0 + n)
    if i1 <= i0 or not freqs:
        return
    inv_sr = 1.0 / SR
    inv_n = 1.0 / max(1, n)
    sin_lut = SIN_LUT
    lut_scale = LUT_SIZE / TWO_PI
    mask = LUT_MASK
    scale = amp / max(1, len(freqs))
    for fi, freq in enumerate(freqs):
        fl = freq * (1.0 - detune * (0.5 + 0.25 * (fi % 3)))
        fr = freq * (1.0 + detune * (0.5 + 0.25 * ((fi + 1) % 3)))
        inc_l = fl * TWO_PI * inv_sr
        inc_r = fr * TWO_PI * inv_sr
        ph_l = fi * 1.1
        ph_r = fi * 2.3
        for k in range(i1 - i0):
            u = k * inv_n
            env = math.sin(math.pi * u) ** 1.35
            mod = 0.88 + 0.12 * sin_lut[int((k * inv_sr * lfo_hz * TWO_PI + fi) * lut_scale) & mask]
            e = env * mod * scale
            ph_l += inc_l
            ph_r += inc_r
            vl = sin_lut[int(ph_l * lut_scale) & mask] * 0.78 + sin_lut[int(ph_l * 2.0 * lut_scale) & mask] * 0.22
            vr = sin_lut[int(ph_r * lut_scale) & mask] * 0.78 + sin_lut[int(ph_r * 2.0 * lut_scale) & mask] * 0.22
            idx = i0 + k
            left[idx] += vl * e
            right[idx] += vr * e


def add_noise_burst(
    left: array.array,
    right: array.array,
    rng: random.Random,
    start_s: float,
    dur_s: float,
    amp: float,
    pan: float = 0.0,
    cutoff_hz: float = 2400.0,
    highpass_hz: float = 400.0,
    attack_s: float = 0.005,
    decay_k: float = 12.0,
    tone_hz: float = 0.0,
) -> None:
    """Filtered foley grain (graphite scratch, paper brush, rain hiss, print stamp, slash)."""
    n_total = len(left)
    i0 = max(0, int(start_s * SR))
    n = int(dur_s * SR)
    i1 = min(n_total, i0 + n)
    if i1 <= i0 or amp <= 0.0:
        return
    gl, gr = pan_gains(pan)
    gl *= amp
    gr *= amp
    atk = max(1, int(attack_s * SR))
    inv_sr = 1.0 / SR
    inv_n = 1.0 / max(1, n)
    lp_a = min(0.98, max(0.01, (TWO_PI * cutoff_hz * inv_sr) / (1.0 + TWO_PI * cutoff_hz * inv_sr)))
    hp_a = min(0.99, max(0.01, 1.0 / (1.0 + TWO_PI * highpass_hz * inv_sr)))
    lp = 0.0
    hp = 0.0
    prev_in = 0.0
    tone_ph = 0.0
    tone_inc = tone_hz * TWO_PI * inv_sr
    exp = math.exp
    rand = rng.random
    sin_lut = SIN_LUT
    lut_scale = LUT_SIZE / TWO_PI
    mask = LUT_MASK

    for k in range(i1 - i0):
        x = rand() * 2.0 - 1.0
        hp = hp_a * (hp + x - prev_in)
        prev_in = x
        lp += lp_a * (hp - lp)
        sig = lp
        if tone_hz > 0.0:
            tone_ph += tone_inc
            sig = sig * 0.65 + sin_lut[int(tone_ph * lut_scale) & mask] * 0.35
        t = k * inv_sr
        u = k * inv_n
        env = (k / atk if k < atk else 1.0) * exp(-decay_k * t) * (1.0 - u)
        v = sig * env
        idx = i0 + k
        left[idx] += v * gl
        right[idx] += v * gr


def add_percussion_hit(
    left: array.array,
    right: array.array,
    rng: random.Random,
    start_s: float,
    amp: float,
    kind: str = "woodblock",
    pan: float = 0.0,
) -> None:
    """Crisp deterministic foley/percussion transient."""
    if kind == "woodblock":
        add_note(left, right, start_s, 0.11, 780.0, amp * 0.85, pan, timbre="marimba", attack_s=0.001, decay_k=36.0, glide_ratio=0.92)
        add_noise_burst(left, right, rng, start_s, 0.03, amp * 0.25, pan, cutoff_hz=3800, highpass_hz=1200, attack_s=0.001, decay_k=90.0)
    elif kind == "click":
        add_note(left, right, start_s, 0.035, 2200.0, amp * 0.55, pan, timbre="sine", attack_s=0.0005, decay_k=110.0, glide_ratio=0.65)
        add_noise_burst(left, right, rng, start_s, 0.02, amp * 0.45, pan, cutoff_hz=6200, highpass_hz=1800, attack_s=0.0005, decay_k=140.0)
    elif kind == "taiko":
        add_note(left, right, start_s, 0.65, 118.0, amp * 1.15, pan, timbre="sine", attack_s=0.003, decay_k=5.8, glide_ratio=0.58)
        add_noise_burst(left, right, rng, start_s, 0.12, amp * 0.38, pan, cutoff_hz=1600, highpass_hz=180, attack_s=0.002, decay_k=24.0)
    elif kind == "kick":
        add_note(left, right, start_s, 0.28, 124.0, amp * 1.0, pan, timbre="sine", attack_s=0.002, decay_k=13.0, glide_ratio=0.42)
    elif kind == "solenoid":
        add_note(left, right, start_s, 0.045, 1480.0, amp * 0.5, pan, timbre="pulse", attack_s=0.0006, decay_k=85.0, glide_ratio=0.8)
        add_noise_burst(left, right, rng, start_s, 0.025, amp * 0.45, pan, cutoff_hz=5000, highpass_hz=900, attack_s=0.0005, decay_k=110.0)
    elif kind == "slash":
        add_noise_burst(left, right, rng, start_s, 0.36, amp * 0.95, pan, cutoff_hz=7200, highpass_hz=1600, attack_s=0.004, decay_k=9.5, tone_hz=1860.0)
        add_note(left, right, start_s + 0.015, 0.72, 1318.5, amp * 0.42, pan * -0.5, timbre="bell", attack_s=0.002, decay_k=4.2)


def add_ambient_bed(
    left: array.array,
    right: array.array,
    rng: random.Random,
    dur_s: float,
    amp: float,
    cutoff_hz: float,
    highpass_hz: float,
    hum_hz: float = 0.0,
    hum_amp: float = 0.0,
    flutter_hz: float = 0.0,
) -> None:
    """Subtle continuous texture bed (paper room air, rain hiss, projector flutter, neon ballast)."""
    n = len(left)
    inv_sr = 1.0 / SR
    lp_a = min(0.95, max(0.005, (TWO_PI * cutoff_hz * inv_sr) / (1.0 + TWO_PI * cutoff_hz * inv_sr)))
    hp_a = min(0.995, max(0.01, 1.0 / (1.0 + TWO_PI * highpass_hz * inv_sr)))
    lpl = lpr = hpl = hpr = pl = pr = 0.0
    rand = rng.random
    sin_lut = SIN_LUT
    lut_scale = LUT_SIZE / TWO_PI
    mask = LUT_MASK
    hum_inc = hum_hz * TWO_PI * inv_sr
    flut_inc = flutter_hz * TWO_PI * inv_sr
    hum_ph = 0.0
    flut_ph = 0.0

    for i in range(n):
        xl = rand() * 2.0 - 1.0
        xr = rand() * 2.0 - 1.0
        hpl = hp_a * (hpl + xl - pl)
        pl = xl
        lpl += lp_a * (hpl - lpl)
        hpr = hp_a * (hpr + xr - pr)
        pr = xr
        lpr += lp_a * (hpr - lpr)
        mod = 1.0
        if flutter_hz > 0.0:
            flut_ph += flut_inc
            mod = 0.72 + 0.28 * sin_lut[int(flut_ph * lut_scale) & mask]
        hum = 0.0
        if hum_hz > 0.0 and hum_amp > 0.0:
            hum_ph += hum_inc
            hum = (
                sin_lut[int(hum_ph * lut_scale) & mask] * 0.7
                + sin_lut[int(hum_ph * 2.0 * lut_scale) & mask] * 0.3
            ) * hum_amp
        left[i] += lpl * amp * mod + hum
        right[i] += lpr * amp * mod + hum


def render_cluster_track(
    style: str,
    cluster: str,
    fps: float,
    dur_s: float,
    left: array.array,
    right: array.array,
    rng: random.Random,
) -> None:
    """Compose a 3-act (0-3.3s, 3.3-7.0s, 7.0-10.0s) medium-authentic soundtrack."""
    slug = style.replace("bm/", "").strip()
    root_shift = (make_seed(slug, cluster, fps) % 5) - 2  # subtle style-unique transposition

    if cluster == "sketch-and-illustration":
        # Warm marimba + acoustic harmonic bed + directional graphite/paper foley
        scale = [60, 62, 64, 67, 69, 72, 74, 76, 79]
        scale = [n + root_shift for n in scale]
        add_pad(left, right, 0.0, 4.2, [midi_hz(scale[0] - 12), midi_hz(scale[2] - 12), midi_hz(scale[3])], 0.085, detune=0.0025)
        add_pad(left, right, 3.2, 4.4, [midi_hz(scale[1] - 12), midi_hz(scale[4] - 12), midi_hz(scale[5])], 0.095, detune=0.003)
        add_pad(left, right, 6.6, 3.4, [midi_hz(scale[0] - 12), midi_hz(scale[3] - 12), midi_hz(scale[5]), midi_hz(scale[7])], 0.105, detune=0.0025)
        add_ambient_bed(left, right, rng, dur_s, 0.018, cutoff_hz=2600, highpass_hz=600)

        # Marimba arpeggio motif evolving across 3 acts
        step_t = 0.25
        idx_pattern = [0, 2, 3, 5, 4, 3, 2, 5, 6, 5, 4, 7, 5, 3, 4, 2]
        t = 0.12
        bi = 0
        while t < dur_s - 0.55:
            act = 1 if t < 3.3 else (2 if t < 7.0 else 3)
            note = scale[idx_pattern[bi % len(idx_pattern)]]
            if act == 2 and bi % 4 == 0:
                note += 12
            amp = 0.14 if act == 1 else (0.18 if act == 2 else 0.16)
            pan = math.sin(bi * 0.7) * 0.42
            add_note(left, right, t, 0.42, midi_hz(note), amp, pan, timbre="marimba", decay_k=5.2)
            if act >= 2 and bi % 2 == 0:
                add_note(left, right, t + 0.125, 0.30, midi_hz(scale[(bi + 3) % 6] + 12), 0.075, -pan * 0.7, timbre="bell", decay_k=7.5)
            # Graphite pencil hatching strokes synced to 1-on-2 drawing cadence
            if bi % 2 == 0 and t < 8.8:
                add_noise_burst(
                    left, right, rng, t + 0.03, 0.16, 0.085 if act == 2 else 0.06,
                    pan=rng.uniform(-0.35, 0.35), cutoff_hz=3600, highpass_hz=1100, attack_s=0.015, decay_k=9.0,
                )
            t += step_t
            bi += 1
        # Hero act magnifying shimmer / page settle
        add_note(left, right, 3.30, 0.9, midi_hz(scale[5] + 12), 0.13, -0.2, timbre="bell", decay_k=3.2)
        add_note(left, right, 7.00, 1.8, midi_hz(scale[0] + 12), 0.14, 0.0, timbre="bell", decay_k=2.0)
        add_note(left, right, 7.15, 1.8, midi_hz(scale[3] + 12), 0.12, 0.25, timbre="bell", decay_k=2.1)

    elif cluster == "print-craft-and-flat":
        # Bauhaus / print press minimalist geometric chords + crisp woodblock/press clicks
        scale = [57, 60, 62, 64, 67, 69, 72, 76]
        scale = [n + root_shift for n in scale]
        add_pad(left, right, 0.0, 3.8, [midi_hz(scale[0] - 12), midi_hz(scale[4] - 12)], 0.08, detune=0.0018)
        add_pad(left, right, 3.3, 4.2, [midi_hz(scale[1] - 12), midi_hz(scale[3]), midi_hz(scale[5])], 0.095, detune=0.002)
        add_pad(left, right, 6.8, 3.2, [midi_hz(scale[0] - 12), midi_hz(scale[4] - 12), midi_hz(scale[6])], 0.10, detune=0.0018)
        add_ambient_bed(left, right, rng, dur_s, 0.012, cutoff_hz=1800, highpass_hz=400)

        beat = 0.25  # 120 BPM geometric grid
        for bi in range(int((dur_s - 0.4) / beat)):
            t = 0.08 + bi * beat
            act = 1 if t < 3.3 else (2 if t < 7.0 else 3)
            if bi % 4 == 0:
                add_percussion_hit(left, right, rng, t, 0.17 if act == 2 else 0.12, kind="kick", pan=0.0)
                add_note(left, right, t, 0.48, midi_hz(scale[0] - 12 if bi % 8 == 0 else scale[4] - 12), 0.15, 0.0, timbre="rhodes", decay_k=4.5)
            if bi % 2 == 1:
                add_percussion_hit(left, right, rng, t, 0.12 if act >= 2 else 0.08, kind="woodblock", pan=0.35 if bi % 4 == 1 else -0.35)
            if act == 2 or bi % 2 == 0:
                n_idx = (bi * 3 + act) % len(scale)
                add_note(left, right, t, 0.34, midi_hz(scale[n_idx]), 0.13 if act == 2 else 0.10, math.sin(bi) * 0.4, timbre="rhodes", decay_k=6.0)
            if bi % 4 == 2 and t < 8.5:
                add_noise_burst(left, right, rng, t, 0.09, 0.06, pan=0.0, cutoff_hz=3200, highpass_hz=900, attack_s=0.005, decay_k=22.0)
        # Crisp exhibition lock chords on act transitions
        for lock_t, chord in [(3.30, [0, 3, 5]), (7.00, [0, 4, 6, 7])]:
            add_percussion_hit(left, right, rng, lock_t, 0.20, kind="woodblock", pan=0.0)
            for ci, idx in enumerate(chord):
                add_note(left, right, lock_t + ci * 0.02, 1.3, midi_hz(scale[idx]), 0.11, (ci - 1.5) * 0.25, timbre="rhodes", decay_k=2.4)

    elif cluster == "technical-diagrams":
        # Stepper motor glides + solenoid pen clicks + analytical precision plucks
        scale = [62, 64, 67, 69, 71, 74, 76, 79]
        scale = [n + root_shift for n in scale]
        add_ambient_bed(left, right, rng, dur_s, 0.015, cutoff_hz=3200, highpass_hz=700, hum_hz=120.0, hum_amp=0.012)
        add_pad(left, right, 0.0, 9.8, [midi_hz(scale[0] - 24), midi_hz(scale[3] - 12)], 0.065, detune=0.0015, lfo_hz=0.4)

        # Dual-axis stepper motor sweeps + brass pen solenoid drops
        step_t = 0.20
        for bi in range(int((dur_s - 0.45) / step_t)):
            t = 0.06 + bi * step_t
            act = 1 if t < 3.3 else (2 if t < 7.0 else 3)
            # Stepper motor harmonic glide (signature flatbed plotter / drafting servo voice)
            if slug == "flatbed-pen-plotter" or bi % 2 == 0:
                base_hz = 220.0 + 140.0 * (0.5 + 0.5 * math.sin(t * (2.6 if act == 2 else 1.4)))
                glide = 1.18 if (bi % 3 == 0) else 0.86
                add_note(
                    left, right, t, step_t * 0.92, base_hz, 0.075 if act == 2 else 0.055,
                    pan=math.sin(t * 2.1) * 0.45, timbre="pulse", attack_s=0.005, decay_k=3.2, glide_ratio=glide,
                )
            # Pen-down solenoid / drafting ruler click
            if bi % 3 == 0 or (act == 2 and bi % 2 == 0):
                add_percussion_hit(left, right, rng, t, 0.13 if act == 2 else 0.09, kind="solenoid", pan=rng.uniform(-0.3, 0.3))
            # Clean analytical Steve-Reich pluck arpeggio
            n_idx = (bi * 2 + (1 if act == 2 else 0)) % len(scale)
            add_note(left, right, t, 0.28, midi_hz(scale[n_idx]), 0.12 if act >= 2 else 0.09, math.cos(bi * 0.8) * 0.38, timbre="pluck", decay_k=7.0)
            # Pen nib scratching paper
            if t < 9.0 and bi % 2 == 1:
                add_noise_burst(left, right, rng, t + 0.02, 0.12, 0.048, pan=math.sin(t) * 0.3, cutoff_hz=4400, highpass_hz=1500, attack_s=0.008, decay_k=14.0)
        # Final pen lift & verification chime
        add_percussion_hit(left, right, rng, 7.0, 0.18, kind="solenoid", pan=0.0)
        add_note(left, right, 7.05, 1.9, midi_hz(scale[5]), 0.13, -0.2, timbre="bell", decay_k=2.0)
        add_note(left, right, 7.20, 1.8, midi_hz(scale[7]), 0.11, 0.2, timbre="bell", decay_k=2.2)

    elif cluster == "cartoon-and-film":
        # Projector flutter / nocturnal rain + plucked minor tension + comic impact & slash
        scale = [57, 60, 62, 64, 67, 69, 72, 74, 76]  # A minor pentatonic dramatic feel
        scale = [n + root_shift for n in scale]
        is_manga = slug == "mono-screentone-manga"
        add_ambient_bed(
            left, right, rng, dur_s, 0.042 if is_manga else 0.028,
            cutoff_hz=4200 if is_manga else 2800, highpass_hz=900 if is_manga else 500,
            flutter_hz=15.0 if not is_manga else 0.0,
        )
        add_pad(left, right, 0.0, 6.8, [midi_hz(scale[0] - 12), midi_hz(scale[4] - 12)], 0.09, detune=0.0035)
        add_pad(left, right, 6.4, 3.6, [midi_hz(scale[0] - 12), midi_hz(scale[2] - 12), midi_hz(scale[5])], 0.11, detune=0.004)

        beat = 0.25
        for bi in range(int((dur_s - 0.4) / beat)):
            t = 0.08 + bi * beat
            act = 1 if t < 3.3 else (2 if t < 7.0 else 3)
            # Shamisen / dramatic pluck rhythm
            if bi % 2 == 0 or act == 2:
                note = scale[(bi * 2 + (3 if act == 2 else 0)) % len(scale)]
                add_note(left, right, t, 0.32, midi_hz(note), 0.14 if act == 2 else 0.10, math.sin(bi * 0.9) * 0.4, timbre="pluck", decay_k=8.2)
            # Taiko / comic panel reveal drum hits
            if bi % 4 == 0:
                add_percussion_hit(left, right, rng, t, 0.18 if act == 2 else 0.12, kind="taiko", pan=0.0)
            if act == 2 and bi % 4 == 2:
                add_percussion_hit(left, right, rng, t, 0.14, kind="woodblock", pan=0.35 if bi % 8 == 2 else -0.35)
        # Signature dramatic beats: Act 2 entry impact + peak vermilion katana slash + Act 3 stamp
        add_percussion_hit(left, right, rng, 3.30, 0.26, kind="taiko", pan=0.0)
        add_percussion_hit(left, right, rng, 5.10, 0.34, kind="slash", pan=0.15)
        add_percussion_hit(left, right, rng, 5.18, 0.30, kind="taiko", pan=-0.1)
        add_percussion_hit(left, right, rng, 7.00, 0.24, kind="taiko", pan=0.0)
        add_note(left, right, 7.04, 2.1, midi_hz(scale[5]), 0.13, 0.0, timbre="bell", decay_k=1.8)

    elif cluster == "screen-and-luminous":
        # Phosphor sine / 1-bit pulse / rain hiss / neon ballast / glowing chimes
        scale = [60, 62, 67, 69, 72, 74, 79, 81]
        scale = [n + root_shift for n in scale]
        is_bilevel = slug == "bilevel-dither-3d"
        is_scope = slug == "phosphor-scope-math"
        hum_f = 100.0 if slug == "wet-street-neon" else (60.0 if is_scope else 0.0)
        add_ambient_bed(
            left, right, rng, dur_s, 0.026 if slug == "wet-street-neon" else 0.016,
            cutoff_hz=3600, highpass_hz=900, hum_hz=hum_f, hum_amp=0.018 if hum_f else 0.0,
        )
        add_pad(left, right, 0.0, 4.5, [midi_hz(scale[0] - 12), midi_hz(scale[2] - 12)], 0.08, detune=0.0022)
        add_pad(left, right, 3.4, 4.2, [midi_hz(scale[1] - 12), midi_hz(scale[3] - 12), midi_hz(scale[4])], 0.095, detune=0.0025)
        add_pad(left, right, 6.8, 3.2, [midi_hz(scale[0] - 12), midi_hz(scale[2] - 12), midi_hz(scale[4]), midi_hz(scale[6])], 0.105, detune=0.002)

        step = 0.1875 if is_bilevel else 0.25
        lead_timbre = "pulse" if is_bilevel else ("fm_scope" if is_scope else "bell")
        for bi in range(int((dur_s - 0.4) / step)):
            t = 0.08 + bi * step
            act = 1 if t < 3.3 else (2 if t < 7.0 else 3)
            note = scale[(bi * 3 + act) % len(scale)]
            add_note(
                left, right, t, step * 1.45, midi_hz(note), 0.13 if act == 2 else 0.10,
                pan=math.sin(bi * 0.65) * 0.48, timbre=lead_timbre, decay_k=5.8 if is_bilevel else 3.8,
            )
            if bi % 4 == 0:
                add_note(left, right, t, 0.45, midi_hz(scale[0] - 24 if bi % 8 == 0 else scale[2] - 24), 0.14, 0.0, timbre="pulse" if is_bilevel else "sine", decay_k=4.0)
            if is_bilevel and bi % 2 == 0:
                add_percussion_hit(left, right, rng, t, 0.085 if act == 2 else 0.055, kind="click", pan=rng.uniform(-0.4, 0.4))
        # Block-resolve / quantization transition sweeps at 3.3s and 7.0s
        for tr_t in (3.30, 7.00):
            add_noise_burst(left, right, rng, tr_t - 0.08, 0.22, 0.09, pan=0.0, cutoff_hz=5400, highpass_hz=1200, attack_s=0.02, decay_k=10.0, tone_hz=880.0)
            add_note(left, right, tr_t, 1.5, midi_hz(scale[4]), 0.14, 0.0, timbre="bell", decay_k=2.4)

    else:
        # spatial-and-instruments: sonar pings, scanner hum, thermal shutter, tactile marimba beads
        scale = [57, 60, 64, 67, 69, 72, 76, 79]
        scale = [n + root_shift for n in scale]
        is_radar = slug == "radar-sweep-doc"
        is_thermal = slug == "radiometric-thermal"
        add_ambient_bed(left, right, rng, dur_s, 0.022, cutoff_hz=1900, highpass_hz=260, hum_hz=82.0, hum_amp=0.022)
        add_pad(left, right, 0.0, 5.2, [midi_hz(scale[0] - 12), midi_hz(scale[3] - 12)], 0.095, detune=0.0028, lfo_hz=0.22)
        add_pad(left, right, 4.4, 5.6, [midi_hz(scale[0] - 12), midi_hz(scale[2] - 12), midi_hz(scale[4])], 0.105, detune=0.003, lfo_hz=0.28)

        # Periodic radar sonar sweep pings (every ~1.65s -> 6 clean sweeps in 10s)
        ping_step = 1.60 if is_radar else 1.25
        pi = 0
        pt = 0.25
        while pt < dur_s - 0.7:
            act = 1 if pt < 3.3 else (2 if pt < 7.0 else 3)
            ping_hz = midi_hz(scale[5] + (4 if act == 2 else 0)) if is_radar else midi_hz(scale[(pi * 2) % len(scale)])
            pan = math.sin(pi * 1.1) * 0.45
            add_note(left, right, pt, 1.25, ping_hz, 0.18 if act == 2 else 0.14, pan, timbre="sonar", attack_s=0.003, decay_k=3.2)
            # Secondary target echo return
            add_note(left, right, pt + 0.28, 0.75, ping_hz * 1.5, 0.085, -pan * 0.6, timbre="bell", attack_s=0.004, decay_k=5.0)
            if is_thermal:
                add_percussion_hit(left, right, rng, pt, 0.14, kind="solenoid", pan=0.0)
                add_percussion_hit(left, right, rng, pt + 0.06, 0.10, kind="click", pan=0.0)
            pt += ping_step
            pi += 1

        # Telemetry ticks & subtle documentary pulse
        tick_step = 0.25
        for bi in range(int((dur_s - 0.4) / tick_step)):
            t = 0.12 + bi * tick_step
            act = 1 if t < 3.3 else (2 if t < 7.0 else 3)
            if bi % 2 == 0:
                add_percussion_hit(left, right, rng, t, 0.075 if act == 2 else 0.05, kind="click", pan=math.sin(bi) * 0.3)
            if bi % 4 == 1 or (act == 2 and bi % 2 == 1):
                add_note(left, right, t, 0.36, midi_hz(scale[(bi + act) % len(scale)]), 0.095, math.cos(bi) * 0.35, timbre="marimba", decay_k=5.5)


def write_raw_wav(path: Path, left: array.array, right: array.array) -> None:
    n = len(left)
    # Apply smooth 0.05s fade-in and 0.35s fade-out + soft tanh ceiling to avoid clipping before loudnorm
    fade_in = int(0.05 * SR)
    fade_out = int(0.35 * SR)
    peak = max(1e-6, max(max(abs(x) for x in left), max(abs(x) for x in right)))
    norm_gain = min(1.8, 0.72 / peak)

    pcm = array.array("h")
    tanh = math.tanh
    for i in range(n):
        env = 1.0
        if i < fade_in:
            env = i / fade_in
        elif i >= n - fade_out:
            env = max(0.0, (n - 1 - i) / fade_out)
        vl = tanh(left[i] * norm_gain * env)
        vr = tanh(right[i] * norm_gain * env)
        pcm.append(max(-32767, min(32767, int(round(vl * 32767.0)))))
        pcm.append(max(-32767, min(32767, int(round(vr * 32767.0)))))

    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def master_with_ffmpeg(raw_wav: Path, out_path: Path, dur_s: float) -> dict:
    """Two-pass ffmpeg loudnorm to -14.0 LUFS, TP <= -1.5 dBFS, exact duration."""
    measure = subprocess.run(
        [
            "ffmpeg", "-hide_banner", "-y", "-i", str(raw_wav),
            "-af", "loudnorm=I=-14.0:TP=-1.8:LRA=9:print_format=json",
            "-f", "null", "-",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    m = re.search(r"\{[^{}]*\"input_i\"[^{}]*\}", measure.stderr, re.S)
    if not m:
        raise RuntimeError(f"loudnorm measurement JSON not found:\n{measure.stderr[-600:]}")
    stats = json.loads(m.group(0))

    fade_out_st = max(0.0, dur_s - 0.35)
    af = (
        f"loudnorm=I=-14.0:TP=-1.8:LRA=9:linear=true"
        f":measured_I={stats['input_i']}"
        f":measured_LRA={stats['input_lra']}"
        f":measured_TP={stats['input_tp']}"
        f":measured_thresh={stats['input_thresh']}"
        f":offset={stats['target_offset']},"
        f"alimiter=limit=0.83:level=false:attack=3:release=40,"
        f"atrim=start=0:duration={dur_s:.6f},"
        f"apad=whole_dur={dur_s:.6f},"
        f"afade=t=in:st=0:d=0.05,"
        f"afade=t=out:st={fade_out_st:.3f}:d=0.35"
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    ext = out_path.suffix.lower()
    cmd = ["ffmpeg", "-hide_banner", "-y", "-i", str(raw_wav), "-af", af, "-ar", str(SR), "-ac", "2"]
    if ext == ".wav":
        cmd += ["-c:a", "pcm_s16le", "-fflags", "+bitexact", "-flags:a", "+bitexact", str(out_path)]
    elif ext in (".m4a", ".aac", ".mp4"):
        cmd += ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(out_path)]
    else:
        cmd += ["-c:a", "pcm_s16le", str(out_path)]
    subprocess.run(cmd, capture_output=True, text=True, check=True)
    return stats


def main() -> int:
    parser = argparse.ArgumentParser(description="Deterministic 48kHz stereo soundtrack synth for Beiming 33 styles")
    parser.add_argument("--style", required=True, help="Style slug (e.g. colored-pencil-cutaway)")
    parser.add_argument("--cluster", default="sketch-and-illustration", help="Craft cluster family id")
    parser.add_argument("--fps", type=float, default=30.0, help="Native card fps (e.g. 24, 30, 60)")
    parser.add_argument("--duration", type=float, default=10.0, help="Exact soundtrack duration in seconds")
    parser.add_argument("--out", required=True, help="Output .wav or .m4a path")
    parser.add_argument("--quiet", action="store_true", help="Suppress stdout summary")
    args = parser.parse_args()

    dur_s = float(args.duration)
    n_samples = int(round(dur_s * SR))
    left = array.array("d", [0.0]) * n_samples
    right = array.array("d", [0.0]) * n_samples
    rng = random.Random(make_seed(args.style, args.cluster, args.fps))

    render_cluster_track(args.style, args.cluster, args.fps, dur_s, left, right, rng)

    out_path = Path(args.out).resolve()
    with tempfile.TemporaryDirectory(prefix="bm_style_audio_") as td:
        raw_wav = Path(td) / "raw.wav"
        write_raw_wav(raw_wav, left, right)
        master_with_ffmpeg(raw_wav, out_path, dur_s)

    if not args.quiet:
        print(f"synthesized {out_path} ({args.style} / {args.cluster}, {dur_s:.3f}s, 48kHz stereo)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
