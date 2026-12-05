# -*- coding: utf-8 -*-
"""{{TITLE}} 的声音：远风 + 远处水面 + 片名落定时一声玻璃铃 + 很低的持续音，全部用 engine/audio。
由 engine/native/prepare.mjs 调用：PYTHONPATH = 仓库根，BNE_OUT = 输出 wav，BNE_DUR = 片长（秒），BNE_FILM = 作品目录。
玻璃铃的时刻读 film.json 的 events（id = "title" 的帧号）——画面与声音用同一个帧号，改一处两边一起动。
混音直接定到 −14 LUFS、真峰值限制在 −1.5 dBTP（engine.audio.mixing.loudness_to 带真峰值限制器）；渲染入口再按实测
做纯线性增益核对——峰值与响度之比太大时它拒绝出片（exit 4），所以限峰要在这里做。
取声口径：本模版全部程序化合成，不取外部采样；要取外部音效/音色包时唯一入口是 engine.audio.resolve_sfx（sfx() 落锁、locked_sfx() 读锁），
真实出片 policy 默认 real_first 并写 films/{{NAME}}/audio.lock.json，CI 离线设 BEIMING_SFX_OFFLINE=1 时零网络。"""
import json
import os
from pathlib import Path

import numpy as np
import soundfile as sf

from engine.audio import ambience, dsp, mixing, synth

FILM = Path(os.environ.get('BNE_FILM', Path(__file__).resolve().parent))
SPEC = json.loads((FILM / 'film.json').read_text(encoding='utf-8'))
TIMING = SPEC['output']
D = float(os.environ.get('BNE_DUR', TIMING['frameCount'] / TIMING['fps']))
OUT = Path(os.environ.get('BNE_OUT', FILM / 'media' / 'mix.wav'))
LAND = next(e['frame'] for e in SPEC['events'] if e['id'] == 'title') / TIMING['fps']


# ── 声源路由：本模版默认全部程序化合成，不取任何外部采样。要取外部音效/音色包时，唯一入口是 resolve_sfx ──
# 真实出片：policy 默认 real_first（BEIMING_SFX_POLICY 可改 gpu_bne_first），选材结果原子写入 <作品目录>/audio.lock.json。
# CI / 离线：设 BEIMING_SFX_OFFLINE=1，resolve_sfx 跳过 tier2_freesound 等在线源、零网络，回退到本地源或 tier3_procedural。
# 离线与在线只差「选材」，不差混音、响度与声画对位；锁随作品提交，出片以锁为准（渲染期用 locked_sfx 读锁）。
def sfx(query, cue_id, *, duration_s=0.6, seed=0, category=None, **kw):
    """取一个音效并落锁：不要自己下载、扫盘或直接读 audio_cache 里的文件。"""
    from engine.audio.resolve_sfx import resolve_sfx
    return resolve_sfx(query, cue_id=cue_id, category=category, seed=seed, duration_s=duration_s,
                       lock_path=FILM / 'audio.lock.json', **kw)


def locked_sfx(cue_id):
    """渲染期严格读锁：零网络、零扫盘、零重合成；缺锁、缺条目或哈希不匹配一律 Fail-Closed。"""
    from engine.audio.resolve_sfx import resolve_from_lock_only
    return resolve_from_lock_only(FILM / 'audio.lock.json', cue_id)

y = np.zeros((dsp.N(D), 2))
wind, _ = ambience.wind(D, 11, 'far')
y += wind * .02
y += ambience.water(D, 12, 'far') * .004
t = dsp.T(D)
drone = sum(np.sin(2 * np.pi * f * t) * g for f, g in [(98.0, 1), (147.0, .5), (196.0, .25)])
dsp.place(y, drone * np.minimum(1, t / 1.2) * .01, 0, 1, 0)
dsp.place(y, synth.glass_tone(880, 1.8, decay=.35, octave=.2), LAND, .05, -.25)   # 铃在左：片名在画左

y = dsp.fade(y, .2, .6)
y, gain, _ = mixing.loudness_to(y, -14.0, -1.5)
OUT.parent.mkdir(parents=True, exist_ok=True)
sf.write(OUT, y, dsp.SR, subtype='PCM_24')
print(f'{OUT}  {D:.2f}s  玻璃铃 {LAND:.3f}s  总增益 {gain:+.1f} dB')
