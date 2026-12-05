# -*- coding: utf-8 -*-
"""{{TITLE}} 的声音：远风 + 远处水面 + 片名落定时一声玻璃铃 + 很低的持续音，全部用 engine/audio。
由 engine/native/prepare.mjs 调用：PYTHONPATH = 仓库根，BNE_OUT = 输出 wav，BNE_DUR = 片长（秒），BNE_FILM = 作品目录。
玻璃铃的时刻读 film.json 的 events（id = "title" 的帧号）——画面与声音用同一个帧号，改一处两边一起动。
混音直接定到 −14 LUFS、真峰值限制在 −1.5 dBTP（engine.audio.mixing.loudness_to 带真峰值限制器）；渲染入口再按实测
做纯线性增益核对——峰值与响度之比太大时它拒绝出片（exit 4），所以限峰要在这里做。"""
import json
import os
from pathlib import Path

import numpy as np
import soundfile as sf

from engine.audio import ambience, dsp, mixing, synth


def sfx_cue(query, cue_id, *, category=None, duration_s=0.6, seed=0, lock_path=None, cache_dir=None):
    """默认声源路由：离散音效一律经 engine.audio.resolve_sfx 解析，别自己拉在线源。

    默认策略 real_first（BEIMING_SFX_POLICY 可改 gpu_bne_first，非法值 Fail-Closed）；永不传在线 fetcher，
    BEIMING_SFX_OFFLINE=1 时零网络。资产锁默认写 <作品目录>/audio.lock.json（BEIMING_AUDIO_LOCK 可覆盖），
    解析缓存写 <作品目录>/out/sfx-cache。
    """
    from engine.audio.resolve_sfx import resolve_sfx
    lock = lock_path or os.environ.get('BEIMING_AUDIO_LOCK') or os.path.join(FILM, 'audio.lock.json')
    cache = cache_dir or os.path.join(FILM, 'out', 'sfx-cache')
    return resolve_sfx(query, cue_id=cue_id, category=category, lock_path=lock, cache_dir=cache,
                       freesound_fetcher=None, seed=seed, duration_s=duration_s)


def sfx_pick(query, cue_id, synth, *, category=None, duration_s=0.6, seed=0, lock_path=None, cache_dir=None):
    """离散音效选材：命中真实录音（tier1_byo / tier1_bne）就用它，否则用模版自带的程序化合成。

    选材结果与合成音同长、同峰值，并裁掉起音前的静音，事件帧对位与响度自检不受影响；
    路由落到程序化层（tier3_procedural，含锁里记的来源层）时返回原合成音，模版默认输出逐位不变。
    """
    import numpy as np
    import soundfile as sf
    r = sfx_cue(query, cue_id, category=category, duration_s=duration_s, seed=seed, lock_path=lock_path, cache_dir=cache_dir)
    origin = (r.meta or {}).get('origin_tier') or r.tier
    if origin == 'tier3_procedural':
        return synth
    data, sr = sf.read(r.path, dtype='float32', always_2d=True)
    if sr != 48000 or data.size == 0:
        return synth
    if synth.ndim == 1:
        data = data.mean(axis=1)
    elif data.shape[1] == 1:
        data = np.repeat(data, 2, axis=1)
    peak = float(np.abs(data).max())
    if peak <= 1e-9:
        return synth
    env = np.abs(data).max(axis=1) if data.ndim == 2 else np.abs(data)
    data = data[int(np.argmax(env > peak * 0.01)):]
    out = np.zeros(synth.shape, dtype=np.float32)
    seg = data[:len(out)]
    out[:len(seg)] = seg
    return out * (float(np.abs(synth).max()) / peak)


FILM = Path(os.environ.get('BNE_FILM', Path(__file__).resolve().parent))
SPEC = json.loads((FILM / 'film.json').read_text(encoding='utf-8'))
TIMING = SPEC['output']
D = float(os.environ.get('BNE_DUR', TIMING['frameCount'] / TIMING['fps']))
OUT = Path(os.environ.get('BNE_OUT', FILM / 'media' / 'mix.wav'))
LAND = next(e['frame'] for e in SPEC['events'] if e['id'] == 'title') / TIMING['fps']

y = np.zeros((dsp.N(D), 2))
wind, _ = ambience.wind(D, 11, 'far')
y += wind * .02
y += ambience.water(D, 12, 'far') * .004
t = dsp.T(D)
drone = sum(np.sin(2 * np.pi * f * t) * g for f, g in [(98.0, 1), (147.0, .5), (196.0, .25)])
dsp.place(y, drone * np.minimum(1, t / 1.2) * .01, 0, 1, 0)
dsp.place(y, sfx_pick('glass bell', 'title:bell', synth.glass_tone(880, 1.8, decay=.35, octave=.2), duration_s=1.8, seed=880), LAND, .05, -.25)   # 铃在左：片名在画左

y = dsp.fade(y, .2, .6)
y, gain, _ = mixing.loudness_to(y, -14.0, -1.5)
OUT.parent.mkdir(parents=True, exist_ok=True)
sf.write(OUT, y, dsp.SR, subtype='PCM_24')
print(f'{OUT}  {D:.2f}s  玻璃铃 {LAND:.3f}s  总增益 {gain:+.1f} dB')
