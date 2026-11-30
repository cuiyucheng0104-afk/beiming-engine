# engine/audio/bne · .bne 参数拟合音效包的确定性解码回放

`.bne` 是北冥 GPU 音效拟合实验的参数容器：一段音效的「配方」（模态、噪声包络、点击核、
整形参数、合成调度），不含波形。本包是它的**回放核**：纯 numpy + scipy + 标准库、无 torch、
逐样本确定（同包同种子重渲染一致），与冻结试验脚本 `fitlib.npz_render` / `c7lib.full_render` /
`c8lib.fg_render` / `v3mod/am.py` 逐位等价。

只回放，不拟合：拟合器（fit_*）仍在试验环境里，不进本仓库。

## 命令行

```sh
# 单层资产（A/B 类：模态 + 噪声 + 点击 + 整形）
npm run audio:bne -- --in pack.bne --out out.wav

# 两层资产（C 类：纹理去周期铺满 + 事件层 + 前景原子层）
npm run audio:bne -- --tex texture.bne --evt event.bne --out out.wav

# 选项：--seed N 覆盖包内噪声种子（0 到 2^31−1 的整数）；--no-shape 跳过峰整形；--json 信封
```

输出一律 48 kHz 立体声 PCM_24 WAV（M/S 组装：L=M+S，R=M−S；无侧声道时复制 M）。
退出码：0 成功、2 用法错误（坏包/缺键/调性资产/seed 越界）、3 输入文件不存在。

## Python 接口

```python
from engine.audio.bne import load_bne, render_layer, full_render, ms_to_lr

z = load_bne('pack.bne')              # bytes 或路径；坏包抛 ValueError
y, s = render_layer(z, seed=None, shape=True)      # (M, S|None) float32

zt, ze = load_bne('tex.bne'), load_bne('evt.bne')
y, s = full_render(zt, ze, int(zt['c_n']))         # (M, S|None) float64

x = ms_to_lr(y, s)                    # (n, 2) float32 立体声
```

`pack_bne(z, qscale=0.1)` / `unpack_bne(buf)` / `save_bne(npz, out)` 是本机资产转换工具，
回放链路不需要。

## 确定性约定（与冻结实现一致）

- 中间量一律 float64，输出 float32；`mod_f` 解码后保持 float64。
- 生效种子须为 0 到 2^31−1 的整数标量，派生偏移不受此上限约束。显式种子覆盖包内种子，但 v5 固定段长仍使用纹理包内的计划种子。
- 8 个 `np.random.default_rng` 种子偏移：激励 `seed + crc32(kind+str(p|rate)) % 100000`、
  侧声道 `seed+99`、tile2 主流 `seed+0x7115`、事件备选 `seed+0x7117`、fg 槽位 `seed+0x7118`、
  下滑音 `seed+0x61C`、fg 主流 `uint32(seed)+uint32(0x8F6)`、fg 自然度 `uint32(seed)+uint32(0x51A)`。
- 逐位核验时记录 numpy/scipy、BLAS 版本及实际线程数。本机的四个冻结包在 OpenBLAS 4 线程下与基线逐位一致。A05 在单线程下的哈希与 4 线程不同，核对该基线时请使用 4 线程。

## am 周期调幅

资产带 `am` 键（`[fm, H, 5 带 × H × (p,q)]`，float32）时：未整形回放 → 对 M、S 各乘
分带周期增益（带功率不变）→ 整形链 `acecece`。可选 `am_t0` 给循环拼接的全局时间轴起点。
H 是非负整数，可以存成值为整数的浮点数（合法包就是这样存的）；NaN、无穷、负数、非整数一律 `ValueError`。
不带 `am` 键的资产与无调幅实现逐位相同。**调性资产（`ton_f`）需要谱线合成，超出本运行时范围，
回放抛 ValueError。**

## 前景原子层的串表引用

前景层（`fg`）的节律串（`fg_tr`）用模板号引用模板表。进入渲染前校验：模板号必须是模板表内的下标，
谐波伴音号（`fg_cq`）为负时表示无伴音（编码器写 −1），否则必须是表内下标。越界引用抛 `ValueError`。
v1 的模板号 255 是敲击串标记，不引用模板；
v2/v3 的脚步走 `fg_kh`，串表模板号没有标记。

## 容器格式（codec.py）

`BNE1` magic + LZMA(raw) 压缩的 `uint16 元数据长 + JSON + blobs`；大数组按 STEPS 表量化
（log/lin × 步长 × 可选末轴差分 → int8/16/32）。坏包（magic 错、截断、解压后超过 128 MiB、
压缩流后还有数据、元数据越界、类型未知）一律 `ValueError`；`load_bne` 的后缀不分大小写，`.npz` 读成 dict。
