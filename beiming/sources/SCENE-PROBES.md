# 场景探针

Three 和 Blender 的 `caps().ext["scene.probes"]` 列出各自支持的探针。会话在镜头局部整帧的快门起点量测。

```js
const request = { kind: 'probe.ground', of: ['hand.*'], tol: 0.001 };
const result = await session.probe(24, request);
```

把同样的请求列表写进镜头的 `params.sceneProbes`，每次 `render` 就按列表顺序把各项读数写进 `meta.ext["scene.probes"]`。只请求元数据时也会量测。列表最多 16 项。`of` 支持实体名和 `前缀.*`，省略时取已登记实体。各探针最多交回 50 项明细，省略的数量记为 `truncated`。相机探针按本次输出画幅量测。直接调用可选的 `session.probe(f, request)` 时用镜头的基准画幅。帧源契约的 `session.query` 只接受 `caps.sceneQuery` 登记的种类，传入 `probe.*` 会报 `contract.unsupported-query`。HTTP 的 `/observe/query` 继续查询已保存的元数据。

| kind | 帧源 | 读数 |
| --- | --- | --- |
| `probe.ground` | Three、Blender | 世界坐标 Y=0 以下的最大穿地深度和对应顶点。只报告深于 `tol` 的实体，默认容差 0 米。 |
| `probe.contact` | Blender | S12 接触距离。可给 `against` 选择另一组配对实体，`tol` 是最小报告间隙。穿插深度仍可用 S12 的 `intersect` 查询单独量。 |
| `probe.section` | Blender | 求值网格与指定平面的交线，`axis` 默认 `y`，`offset` 默认 0 米。每项有所属实体 `a` 和一对三维端点 `ends`。面与平面共面时跳过该面。 |
| `probe.deform` | Three、Blender | 当前网格和静止帧 `rest`（默认 0）对应顶点的最大位移，单位米。先分别消去实体根节点的平移和转动，保留缩放、蒙皮和子零件的局部位移。无法识别唯一根节点或拓扑发生变化时交 `unavailable`。 |
| `probe.footslide` | Three | 脚的最低顶点在前后两帧均距地面不超过 `tol`（默认 0.005 米）时，量实体原点在 XZ 平面的位移。单位米/帧，未满足两帧着地条件时 `value` 为 `null`。 |
| `probe.joint-vel` | Three、Blender | 相邻整帧间最短旋转角，单位弧度/帧。按最近 `window` 个间隔（默认 24，最多 120）数连续零速区段。速度小于等于 `tol`（默认 1e-6 弧度/帧）视为零速。可用 `against` 指定主关节，两者各取这段内最早的速度峰值并报告有符号帧差。默认量实体局部旋转，可用 `bone` 和 `againstBone` 指定骨骼。 |
| `probe.near-clip` | Three、Blender | 判断相机前方 `distance`（默认 1 米）的取景锥内有没有网格，并交回最浅的相机轴向深度。会查到位于实际近裁剪面之前的网格。 |
| `probe.tri-budget` | Three、Blender | 统计与取景锥有非零投影面积交集的原始三角面，含实例和部分出画面。省略 `of` 时包括场景里的未登记网格。可给 `limit`，并读 `over`。统计包含互相遮挡的三角面。 |

查询走几何求值，不分配额外像素层。Three 探针读 CPU 上可求值的网格，Blender 探针读依赖图里的求值网格与实例。着色器位移、Cycles 自适应细分、材质透明像素等只在渲染时发生的变化超出几何探针的量测范围。

```sh
node --test beiming/sources/o11.test.mjs beiming/sources/three/s7.test.mjs beiming/sources/blender/s12.test.mjs
```

校准场景植入 0.0019 米穿地、0.139 米形变、0.025 米/帧滑步、2 帧滞后、1 米镜头边界，以及已知的三角面数和剖面交线。现场资产额外核对了 024 僵尸手工程（30 fps，1–600 帧，Blender 5.2.0 LTS）的评值网格与骨架 `ZH_Rig`：`ZH_Hand` 的最低点出现在第 379 帧，实测下陷 0.00190464046，四舍五入为原记录的 0.0019；同一帧导入 Blender 帧源后，直接探针和渲染返回的每帧元数据读数相同。在同一工程上以 `scene_probes.py` 与 `measureProbe`（`probe.joint-vel`，默认 `tol = 1e-6` 弧度/帧）实测骨骼角速度与滞后：

- 爬行步态（`window = 24`）：第 186–210 帧（及第 222–246 帧）`Index_Intermediate_02` 对主骨 `Index_Proximal_01` 实测 `lagFrames = 3`、`plateaus = 0`（主骨峰值 0.133020 弧度/帧在第 195 帧，从骨峰值 0.096960 弧度/帧在第 198 帧）；第 156–180 帧 `Index_Distal_03` 对 `Index_Proximal_01` 为 `lagFrames = 4`（第 157 → 161 帧，从骨峰值 0.032179 弧度/帧），第 186–210 帧为 `lagFrames = 5`（第 195 → 200 帧，从骨峰值 0.041010 弧度/帧）。
- 起跳后空翻与次级跟随（`window = 24`）：第 342–366 帧 `Index_Intermediate_02` 对 `Index_Proximal_01` 实测 `lagFrames = 2`、`plateaus = 1`（第 348 帧 0.406432 → 第 350 帧 0.381191 弧度/帧，第 360–366 帧进入零速平台）；第 336–360 帧绷带尾节 `Bandage_Tail_02` 对 `Bandage_Tail_01` 实测 `lagFrames = 2`、`plateaus = 2`（第 350 → 352 帧，两骨峰值均为 2.024582 弧度/帧）。
- 后段停顿手势（`window = 60`）：第 515–575 帧 `Index_Distal_03` 对 `Index_Proximal_01` 实测 `plateaus = 3`（零速区段第 516–518、535–550、568–575 帧，从骨峰值 0.113692 弧度/帧在第 559 帧）。

13-2（VOWLORN 骑士次级弹簧与重击停顿）尚无实时游戏抓帧，改为按源码二阶阻尼弹簧半隐式欧拉递归（`dt > 0.02` 秒时按 `ceil(dt / 0.02)` 子步积分）与重击关键帧表做数值模拟，再送入 `measureProbe`（`probe.joint-vel`）核对：

- 阶跃旋转输入（第 4 帧 `0 → 0.5` 弧度，`window = 32`、`tol = 1e-6`）：60 fps 下 `ovTw(13, 0.55)`、`ovLn(12, 0.60)`、`ovDr(11, 0.50)` 分别读得 `lagFrames = 4`、`4`、`5`（从关节峰值 0.058841、0.051692、0.051631 弧度/帧），`plateaus = 1`；24 fps（3 子步）下对应 `lagFrames = 1`、`2`、`2`（峰值 0.140014、0.123552、0.127000 弧度/帧），`plateaus = 1`。
- 1.25 秒重击三次 Hermite 曲线（在 0.42 秒蓄势与 0.68 / 0.72 秒落刀设零斜率停顿键）驱动 `ovLn(12, 0.60)` 与 `ovTw(13, 0.55)`：60 fps（`window = 75`）下 `ovLn` 对 `lean` 读得 `lagFrames = 4`（第 36 帧 0.096369 → 第 40 帧 0.059309 弧度/帧），`ovTw` 对 `twist` 读得 `lagFrames = 5`（第 30 帧 0.042640 → 第 35 帧 0.029868 弧度/帧），主通道 `twist` 在 `tol = 1e-6` 下于 0.68–0.72 秒等值停顿段检出 `plateaus = 1`（第 42–43 帧）；24 fps（`window = 30`）下两者分别滞后 1 帧与 2 帧，主通道 `twist` 与 `lean` 在 `tol = 5e-3` 弧度/帧下均检出 `plateaus = 2`（蓄势停顿与落刀停顿）。

其余数值的校准证据来自可执行夹具。Robot Pop 的位移定义和绑定工程未公开，03C 的截面脚本所需装配矩阵和网格缓存缺失，22-1 的 12,121,208 面来自原视频视口读数。05-3 的 1 米规则和 VOWLORN 的 0.025 米/帧上限以已知阈值校准。
