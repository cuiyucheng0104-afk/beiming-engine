# -*- coding: utf-8 -*-
"""python -m engine.audio.bne：回放 .bne 参数拟合音效包，输出 48 kHz 立体声 WAV（PCM_24，确定性）。

用法：
  单层资产：python -m engine.audio.bne --in pack.bne --out out.wav [--seed N] [--no-shape] [--json]
  两层资产：python -m engine.audio.bne --tex texture.bne --evt event.bne --out out.wav [--seed N] [--no-shape] [--json]
退出码：0 成功、2 用法错误（坏包、缺键、参数非法、seed 越界）、3 缺依赖（输入文件不存在）。
同种子同包重渲染逐样本一致；--seed 覆盖包内噪声种子（0 到 2^31-1 的整数）。
"""
import os
import sys

from .._cli import ArgumentParser, CliError, rel, run as run_cli, sha256_file
from .codec import load_bne
from .render import full_render, ms_to_lr, render_layer


def make_parser():
    p = ArgumentParser(prog='python -m engine.audio.bne',
                       description='回放 .bne 参数拟合音效包 → 48 kHz 立体声 WAV（PCM_24）：退出码 0 成功、2 用法错误、3 缺依赖')
    p.add_argument('--in', dest='inp', help='单层资产 .bne（含宽带与调性 ton_f 资产，与 --tex/--evt 二选一）')
    p.add_argument('--tex', help='两层资产的纹理层 .bne（须与 --evt 一起给）')
    p.add_argument('--evt', help='两层资产的事件层 .bne（须与 --tex 一起给）')
    p.add_argument('--out', required=True, help='输出 WAV（48 kHz、立体声、PCM_24）')
    p.add_argument('--seed', type=int, default=None, help='覆盖包内噪声种子（默认用包内种子）')
    p.add_argument('--no-shape', action='store_true', help='不做峰整形（shape_* 字段存在也跳过）')
    return p


def _load(path, what):
    if not os.path.isfile(path):
        raise CliError('env.input-missing', f'{what}不存在：{path}')
    try:
        return load_bne(path)
    except ValueError as e:
        raise CliError('usage.bad-pack', f'{what}不是合法的 .bne 包：{e}') from e


def main_cli(args, ctx):
    if args.inp and (args.tex or args.evt):
        raise CliError('usage.conflict', '--in 与 --tex/--evt 二选一')
    if bool(args.tex) != bool(args.evt):
        raise CliError('usage.conflict', '--tex 与 --evt 要一起给')
    if not args.inp and not args.tex:
        raise CliError('usage.missing-input', '要给 --in 或 --tex + --evt', '单层资产用 --in，两层资产用 --tex + --evt')
    shape = not args.no_shape
    try:
        if args.inp:
            z = _load(args.inp, '输入资产')
            y, s = render_layer(z, seed=args.seed, shape=shape)
            kind = 'single'
        else:
            zt = _load(args.tex, '纹理层资产')
            ze = _load(args.evt, '事件层资产')
            for k in ('n', 'c_n'):
                if k not in zt:
                    raise CliError('usage.bad-pack', f'纹理层资产缺键 {k}：不是两层资产')
            y, s = full_render(zt, ze, int(zt["c_n"]), seed=args.seed, shape=shape)
            kind = 'two-layer'
    except CliError:
        raise
    except ValueError as e:
        raise CliError('usage.bad-pack', f'回放失败：{e}') from e
    except KeyError as e:
        raise CliError('usage.bad-pack', f'资产缺键 {e}：不是完整的 .bne 参数包') from e

    import soundfile as sf
    x = ms_to_lr(y, s)
    out = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out) or '.', exist_ok=True)
    sf.write(out, x, 48000, subtype='PCM_24')
    ctx.out(f'{kind} → {rel(out)}（{x.shape[0] / 48000:.3f} s）')
    return {'data': {'kind': kind, 'seconds': round(x.shape[0] / 48000, 6), 'sr': 48000, 'channels': 2,
                     'seed': args.seed, 'shape': shape},
            'outputs': [{'path': rel(out), 'sha256': sha256_file(out), 'kind': 'wav'}]}


def main(argv=None):
    return run_cli(main_cli, make_parser(), argv=argv, command='audio:bne')


if __name__ == '__main__':
    sys.exit(main())
