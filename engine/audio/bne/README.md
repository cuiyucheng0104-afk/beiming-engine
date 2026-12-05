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
退出码：0 成功、2 用法错误（坏包/缺键/参数非法/seed 越界）、3 输入文件不存在。

## Python 接口

```python
from engine.audio.bne import (
    load_bne, render_layer, full_render, ms_to_lr,
    deq_amp, deq_phase, tonal_synth, fq_apply, swell_conv,
)

z = load_bne('pack.bne')              # bytes 或路径；坏包抛 ValueError
y, s = render_layer(z, seed=None, shape=True)      # (M, S|None) float32（宽带与调性通用）

zt, ze = load_bne('tex.bne'), load_bne('evt.bne')
y, s = full_render(zt, ze, int(zt['c_n']))         # (M, S|None) float64

x = ms_to_lr(y, s)                    # (n, 2) float32 立体声
```

`pack_bne(z, qscale=0.1)` / `unpack_bne(buf)` / `save_bne(npz, out)` 是本机资产转换工具，
回放链路不需要。

## 确定性约定（与冻结实现一致）

- 中间量一律 float64，输出 float32；`mod_f`、`ton_f` 解码后保持 float64。
- 生效种子须为 0 到 2^31−1 的整数标量，派生偏移不受此上限约束。显式种子覆盖包内种子，但 v5 固定段长仍使用纹理包内的计划种子。
- 8 个 `np.random.default_rng` 种子偏移：激励 `seed + crc32(kind+str(p|rate)) % 100000`、
  侧声道 `seed+99`、tile2 主流 `seed+0x7115`、事件备选 `seed+0x7117`、fg 槽位 `seed+0x7118`、
  下滑音 `seed+0x61C`、fg 主流 `uint32(seed)+uint32(0x8F6)`、fg 自然度 `uint32(seed)+uint32(0x51A)`。
- 逐位核验时记录 numpy/scipy、BLAS 版本及实际线程数。本机的四个冻结包在 OpenBLAS 4 线程下与基线逐位一致。A05 在单线程下的哈希与 4 线程不同，核对该基线时请使用 4 线程。

## am 周期调幅与调性资产（`ton_f`）

- **宽带带 `am`**：资产带 `am` 键（`[fm, H, 5 带 × H × (p,q)]`，float32）且不含 `ton_f` 时：未整形回放 → 对 M、S 各乘分带周期增益（带功率不变）→ 整形链 `acecece`。可选 `am_t0`（有限整数标量且 `|am_t0| <= 2^53`，默认 0）给循环拼接的全局时间轴起点。`H` 为非负整数（可存成值为整数的浮点数）；NaN、无穷、负数、非整数一律 `ValueError`。不带 `am` 键的宽带资产与无调幅实现逐位相同。
- **调性字段与编码契约**：
  - `ton_f`（Hz，1D 有限非负实数，`<= SR/2`）：`STEPS` 按 `("lin", 0.004, True)` 升序差分量化，`unpack_bne` 解码保持 float64；`pack_bne` 按 `np.argsort(ton_f, kind="stable")` 同步重排 `("ton_f", "ton_qa", "ton_qp", "ton_sqa", "ton_sqp")`，并在含正 `sr` 时校验浮点 `ton_f` 量化上舍入后仍 `<= sr/2`（否则 Fail-Closed 抛 `ValueError`）。
  - `ton_qa`、`ton_qp`（必填，1D 与 `ton_f` 等长，值域 `[0, 255]` 有限整数）：幅度还原 `deq_amp(q)` 为 `q > 0` 时 `10^((q*0.5 - 127)/20)` 否则 `0.0`，相位还原 `deq_phase(q) = q * 2π/256`；`tonal_synth` 以 float64 按 32 条谱线一组顺序累加。
  - 可选字段：成对侧声道谱线 `ton_sqa`/`ton_sqp`、有限实数直流偏置 `ton_dc`/`ton_sdc`、1110 点细频率静态雕刻 `fq_gm`/`fq_gs`（`FQ_FREQS` 网格，0.5 dB 步长，安全值域 `[-256, 256]` 即 `±128 dB`，经反射延拓 `fq_apply` 施加）、`shape_tonal`（0 维整型/布尔标量，按标量真值判定，非零为真；无 `am` 时为真启用 `stages="t"` 柔和峰整形，`0` 不启用 `stages="t"`）、`shape_crest_db`（有限实数标量，安全值域 `[-200, 200]` dB）。
  - 任何缺键、配对缺失、维度/长度不符、NaN/inf/越界/bool 值均按 Fail-Closed 抛 `ValueError`；更换 `seed` 仅影响噪声与侧声道残差，不改变谱线成分。
- **调性无 `am` 回放顺序**：`ton_m`（含可选 `ton_dc`）+ 模态 → 噪声层（可选 `fq_gm` 雕刻）→ 点击 → 门控（存在 `gate_a`/`gate_b` 时对 `y`、`ton_m` 与侧声道谱线一致施加活动区门控及淡入淡出）→ 侧声道（有 `ton_sqa` 时对门控后的 `y - ton_m_gated` 执行 `side_render2`，可选 `fq_gs`，再叠加同样经门控的侧声道谱线与可选 `ton_sdc`；无 `ton_sqa` 时对 `y` 执行 `side_render2` 及可选 `fq_gs`）→ 整形（`shape and "shape_gamma" in z` 时按 `shape_tonal` 标量真值选择 `stages="t"` 或 `"acecece"`，`shape_tonal=0` 不启用 `stages="t"`）。
- **调性带 `am` 回放顺序**：严格纯噪声底契约，显式拒绝 `clk_dpos`、`gate_a`、`use_modal != 0` 与旧版 `side_A`（仅支持 `side_c`/`side_r`，出现任一项一律抛 `ValueError`）；保持原始 `seed` 剔除 `am`/`am_t0`/`fq_*`/`side_*`/`mod_*`、置 `use_modal=0` 并清零调性幅度与直流后以 `shape=False` 渲染纯噪声底 `yn0` → **先 `am_apply(yn0, am, am_t0)` 再可选 `fq_apply(fq_gm)`** → 叠加 `t0=0` 的 M 谱线（谱线不经 `am` 调制）→ 侧声道对雕刻后噪声 `yn` 执行 `side_render2`（自动继承 `am`），可选 `fq_gs` 并叠加侧声道谱线 → 若整形则执行 `swell_conv(passes=8, tol_db=0.05)`（迭代收敛峰因子并恢复原始 RMS）。

## 前景原子层的串表引用

前景层（`fg`）的节律串（`fg_tr`）用模板号引用模板表。进入渲染前校验：模板号必须是模板表内的下标，
谐波伴音号（`fg_cq`）为负时表示无伴音（编码器写 −1），否则必须是表内下标。越界引用抛 `ValueError`。
v1 的模板号 255 是敲击串标记，不引用模板；
v2/v3 的脚步走 `fg_kh`，串表模板号没有标记。

## 容器格式（codec.py）

`BNE1` magic + LZMA(raw) 压缩的 `uint16 元数据长 + JSON + blobs`；大数组按 STEPS 表量化
（log/lin × 步长 × 可选末轴差分 → int8/16/32）。坏包（magic 错、截断、解压后超过 128 MiB、
压缩流后还有数据、元数据越界、类型未知）一律 `ValueError`；`load_bne` 的后缀不分大小写，`.npz` 读成 dict。
