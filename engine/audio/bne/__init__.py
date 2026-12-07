# -*- coding: utf-8 -*-
"""北冥引擎 · .bne 参数拟合音效包的确定性解码回放（北冥原生 · BNE 制作层的回放核，纯 numpy + scipy + 标准库，无 torch）。

codec.py 是 .bne 容器编解码（BNE1 magic + LZMA + 量化差分字段），render.py 是回放核：
单层（模态 + 调性 ton_f 谱线合成 + 细频率雕刻 fq_apply + 多激励 ERB 噪声 + 点击层 + 峰整形/swell_conv + am 周期调幅）
与两层+前景（纹理去周期铺满 + 事件层 + 前景原子层 + 静态 EQ + 侧声道 M/S + C 类整形 + 活动门控）。
用法见 README.md 与 python -m engine.audio.bne --help。"""
from .codec import MAGIC, STEPS, load_bne, pack_bne, save_bne, unpack_bne  # noqa: F401
from .render import SR, band_masks, erb_centers, make_excitation, ms_to_lr, render_layer  # noqa: F401
from .render import shape_apply, shape_apply_c, side_render2  # noqa: F401
from .render import am_apply, am_gains, am_pack, am_unpack  # noqa: F401
from .render import deq_amp, deq_phase, fq_apply, swell_conv, tonal_synth  # noqa: F401
from .render import compose_layers, env_apply, eq_apply, evt_solo, fg_render, full_render, gate_apply, gate_unpack  # noqa: F401
