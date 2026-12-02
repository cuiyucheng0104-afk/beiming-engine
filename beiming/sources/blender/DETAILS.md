# Blender 场景查询与拼装烘焙

## 拼装烘焙

`bakeAssembly` 是一次性离线作业，与 `startSource`、渲染帧和求值核无关。输入是初始**世界坐标**下的代理三角网格，零件名对应卡应用姿态时的对象。顶点用右手 Y-up；实体表面的三角面要一致朝外，以便区分穿入和贴合。默认单位是米，`units: 'mm'` 将输入网格和配方长度一起换算为米，方向、分位数和角度不缩放。

```js
import { bakeAssembly, loadBakedAssembly } from './bake.mjs';

const meshes = {
  stop: { vertices: [[0, 0, 0], [0, 2, 0], [0, 0, 2]], faces: [[0, 1, 2]] },
  tab: { vertices: [[1, 0, 0], [1, 1, 0], [1, 0, 1]], faces: [[0, 1, 2]] },
};
const recipe = { root: 'stop', steps: [
  { op: 'slide', target: 'tab', onto: 'stop', dir: [-1, 0, 0] },
  { op: 'move', target: 'stop+', delta: [0, 0.02, 0] },
] };
await bakeAssembly({ recipe, meshes, outPath: 'asm.baked.json' });
const { parts } = await loadBakedAssembly('asm.baked.json');
// parts.tab.matrix4x4 的平移列为 [-1, 0.02, 0]，parent 为 'stop'。
```

`engine: 'auto'` 优先用 Blender BVHTree，没有 Blender 时用纯 Python。指定 `'python'` 或 `'blender'` 可强制后端；显式指定的程序启动失败或求解失败直接报错。可传 `pythonBin`、`blenderBin`。`meshes` 也可写在 `recipe.meshes`。省略 `outPath` 直接返回内存对象；传路径时返回同一对象，并在成功后将结果写入该路径。

| `op` | 除 `target` 外的参数 | 几何含义 |
| --- | --- | --- |
| `slide` | `onto, dir, push?, quantile?` | 动件顶点向定件投射，定件顶点反向投射。沿单位方向移动到首个命中，或取命中距离分位数，再加 `push`。 |
| `seat` | `onto, dir, maxExtra?, tol?, step?` | 从首次接触开始继续试探；用最近三角面的有符号法线距离计数穿入顶点。默认试探上限 30 mm、容差 0.35 mm、步长 0.25 mm。 |
| `fit` | `onto, rangeX, rangeY, rangeZ, tol?, touchTol?` | 每轴给 `[起点, 终点, 步长]`，固定轴写 `0`。枚举平移，在安全位置中优先选贴合顶点多者。默认穿入容差 0.35 mm、贴合容差 0.4 mm。 |
| `move` / `attach` | `delta` / `parent` | 前者做世界空间平移；后者只登记从属，不改矩阵。 |
| `rot` | `pivot, axis, angleDeg` | 绕经过 `pivot` 的世界轴按右手定则旋转，角度单位为度。 |
| `mirror` | `ref` | 平移到 `ref` 包围盒中心关于 `recipe.centerX` 的镜像位置，不反转网格绕序；省略对称面报错。 |

`slide`/`seat` 无射线命中、`fit` 没有满足容差的候选位置时会报错，不把原位当成成功解。`fit` 的贴合分数来自代理网格样点，不是连续曲面的接触面积；范围、网格细分和法线朝向都会影响结果。用于薄壁或细榫的代理网格要保留接合面的几何。

选择器可写名字、逗号列表或数组。`name+` 包含自身及当时登记的递归子件，`*` 包含已动件和起始 `root`；普通名字只指该件。碰撞步骤成功后自动登记从属。要整体移动已装子树，显式写 `name+`；只改这一步不会对无关件重复施加变换。

每个步骤推荐写成表中的对象，也可按 `[target, op, ...参数]` 排成数组，参数顺序同表。`asm-baked/0.1` 中的 `parts` 按零件名 UTF-8 字节序写出。每件有 `matrix4x4`（行优先、相对于初始世界姿态的刚体变换，平移在最后一列）、`parent`、`touched`。另有 `steps` 摘要和 `recipeSha256` 配方指纹。变换已在世界空间累计，回放时**不要再乘父件矩阵**。时间、进程与文件路径不参与序列化。

回放时给 `assembly.dsl` 的 `baked` 参数传上述对象或已烘焙 JSON 的文件名；`assetAlias: 'kit'` 将 `tab` 对应到镜头物体 `kit.tab`。`progress` 默认 1；`animate: true` 时按镜头从 0 到 `progress` 对相对旋转和平移做线性进度插值（`u=0`/`u=1` 精确对齐初/终姿态）。卡从创建时的世界姿态计算每一帧，不依赖上一帧，且 `exams` 符合 card-file 题号格式（`cal:assembly.dsl`），可直接通过 `cards-data` 装载。

## 场景查询

按[帧源接口契约 §3.7](../../kernel/contracts/source/CONTRACT.md#37-场景查询-scenequery-和-queryresult)的 `SceneQuery` 和 `QueryResult` 交付。查询帧号必须是 `[0, manifest().frames)` 里的整数。查询在该镜头局部整帧的 `sub = 0` 读取评值依赖图。构建脚本的 `state(f)` 临时应用到对象和插口，退出时还原，渲染仍由 `StateKernel` 写自己的关键帧。`cards-data` 用同一套轨道与卡求值，在查询后重新应用上次渲染的姿态，首次渲染前恢复到起始姿态。

```js
const cuts = await session.query(24, { kind: 'intersect', of: ['part.*'], tol: 0.0003 });
const fit = await session.query(24, { kind: 'contact', of: ['part.peg'], against: ['part.bracket'] });
const touches = fit.items.some(({ value }) => value <= 0.0005);
```

`prefix.*` 匹配 `prefix.` 下的所有名字，同名目标去重并按 UTF-8 字节序展开，通配可以匹配零项。直接点名的实体必须在清单里。`intersect` 和 `contact` 使用 `of × against`，省略 `against` 则枚举 `of` 内两两组合。跳过自身，每个无序对只量一次。显式 `against` 时保留首次匹配的 `a` 来自 `of`、`b` 来自 `against`。其余查询照常校验 `against` 的写法和名字。

| 查询 | `value`（米） | `at`（北冥世界坐标，米） |
| --- | --- | --- |
| `bbox3d` | 评值网格世界 AABB 的对角线 | `[minX, minY, minZ, maxX, maxY, maxZ]` |
| `anchor` | 锚点到世界原点的欧氏距离 | `[x, y, z]`，`a` 写成 `entity#anchorName` |
| `belowGround` | `-minY`，只返回严格大于 `tol` 的下陷 | 评值网格的最低顶点 `[x, minY, z]`（同 `y` 按 `x`、`z` 升序确定性破平，与 `three`/`core` 同口径） |
| `intersect` | 最大采样穿插深度，只返回严格大于 `tol` 的读数 | 取得该深度的世界坐标 |
| `contact` | 两实体的最小欧氏间隙，相接或相穿时为零 | 最近两点的中点，相交时可为交点 |

Blender 坐标 `(x, y, z)` 换为北冥 `(x, z, -y)`。实体几何包括登记对象、子对象、集合实例和 `entity.` 前缀下的零件。AABB 和成对检查量修改器生效后的网格。没有网格的实体可以查锚点，几何查询略过无可量对象的项。具名锚点沿用 `MetaCollector.add_anchor` 或 `meta(f)` 的 `anchors` 字段，世界坐标直接交回，`blender=True` 时由注册方法换轴。无具名锚点时用 `entity#origin` 交第一个登记对象的原点。纯逻辑装配取其首个登记的子实体对象，连子实体也没有时取世界原点。

穿插用 AABB 粗筛，再用 Blender `BVHTree.overlap` 找相交三角面。用顶点、三角面中心、被交线切分的边和交线围出的区域采样，对封闭网格做内外分类并量到最近表面的距离。完全包含的网格也参与检测。读数是样点中的最大入内深度，会受网格细分与 Blender 浮点精度影响。`1e-8 m` 以内的深度按表面数值噪声处理，两张开放曲面可报接触，它们自身没有可定义的实体内部。`build(ctx)` 可加 `ignore_pairs: [('part.arm', 'part.hinge')]` 豁免指定关节邻接对的穿插检查，接触查询照常量该对。

接触先用 Blender BVH 找零距离候选和最近面，再以三角面 AABB 下界剪枝，用双精度量顶点到面、边到边及边与面的交点。这也覆盖最近点落在两条边内部的情形。封闭实体完全包含时按穿插记零。传了 `tol > 0` 时也照样返回每对实测间隙，`tol` 既不裁掉超差的对也不将容差内的正间隙改成零。调用方用 `value <= max` 判断接触，正间隙可直接用于悬空诊断。

所有查询按 `value` 降序、再按 `a` 和 `b` 的 UTF-8 字节序排序。超过 50 项时保留前 50 项并用 `truncated` 写省略数，正好 50 项或更少时省略该键。坐标和读数必须有限，零统一写成 `0`。

## 资产装载

`startSource({ assets })` 接收资产引用到文件路径的映射，可覆盖自带资产。`.json` 用 `kit-spec`（`0.1` 或 `0.2`）搭硬表面几何、材质、灯和环境光（米、右手 Y-up、线性光）；写法在 `loadAssets` 里先校验，不合报 `usage.bad-argument` 并说出是哪一项。`.glb` 和 `.gltf` 用 glTF 导入器，`.stl` 原样当 Blender Z-up 米，`.blend` 追加物体并跳过相机。每个网格一个零件，名字只留字母、数字、下划线，重名加 `_2`、`_3`。自带 `rtx-card.json`（`asset:rtx-card@1`）是 `film-min` 的 `s01` 用的三件双槽显卡。

### 零件清单的形状

`parts` 的每个零件是一组项，一项一个形状，搭成同一个网格；每项都带 `material`。`kit-spec/0.2` 比 `0.1` 多后四种，`0.1` 的清单里写了会被拒收。

| `shape` | 字段 | 搭出来的东西 |
|---|---|---|
| `box` | `at`、`size`，可选 `bevel`、`repeat: { count, step }` | 中心在 `at` 的方块（某一边写 0 是没有厚度的薄片）；`repeat` 沿 `step` 排出 `count` 个 |
| `cylinder` | `at`、`radius`、`depth` | 中心在 `at`、轴沿 Z 的圆柱 |
| `ring` | `at`、`inner`、`outer`、`depth` | 方截面的圆环，轴沿 Z |
| `blades` | `at`、`count`、`inner`、`outer`、`width`、`thickness`、`pitchDeg` | 绕 Z 均布的扇叶 |
| `lathe` | `at`、`profile: [[沿轴的位置, 半径], …]`，可选 `axis` | 车削件：剖面绕轴转一圈，两头不在轴上的封成平底 |
| `tube` | `points: [[x, y, z], …]`、`radius`，可选 `bend` | 管线：圆截面沿折线扫过去，两头平口；`bend` 是拐角的圆角半径，不写就是折角。拐得太急会被拒收：圆角放不下 `radius`（切点最远到相邻线段的一半），或者折角之间的线段太短 |
| `prism` | `at`、`polygon: [[u, v], …]`、`depth`，可选 `axis` | 棱柱：垂直于轴的多边形，沿轴两边各拉出 `depth` 的一半 |
| `sphere` | `at`、`radius` | 球 |

`axis` 不写是 `[0, 0, 1]`。多边形的 `u`、`v` 两个方向由轴定：`u = Y × axis`，`v = axis × u`，默认轴下就是 X、Y；轴平行 Y 时式子里的 Y 换成 −Z，所以轴是 +Y 时 `u` 是 +X、`v` 是 −Z。车削件、管线和球按平滑着色出，两面夹角超过 30 度的棱保持锐利。

每个零件的网格在写出之前，顶点和面排成只由几何决定的次序（顶点按坐标，面按各顶点的坐标再比材质；五条边以上的面从坐标最小的顶点起头）。Blender 的倒角、旋转焊接、合并面搭出来的元素先后跟着进程的内存布局走，不排的话同一份清单在常驻进程里第二次装载时面的次序会变，Cycles 的噪点跟着变，同一帧就不逐位相同。坐标完全重合的顶点之间不分先后，棱不排。

### 渲染之前的几何审计

写完清单先量一遍，不用起 Blender：

```sh
node beiming/sources/blender/kit.mjs <清单.json>… [--json] [--tol <米>]
```

查三样：不同零件互相穿进去（`sunk`，同一个零件里的项本来就是拼在一起的，重叠不算）；有东西没碰到主体（`floating`，主体是连在一起的各组里包围盒体积合计最大的那一组）；管线端头的中心没落在别的项上（`loose-end`）。容差默认 0.0003 米。没有问题退出 0；有问题退出 4，清单读不了或写法不合也算；用法不对退出 2。代码里用 `auditKit(spec, { tolM })`，从 `kit.mjs` 导入。

- 只看静止的装配。零件拆开、移动过程里的穿模，仍旧用上面的 `intersect`、`contact` 查询逐帧量。
- 审计是给写清单的人看的读数，不拦装载：故意分开摆的代理件会报悬空；自带的 `rtx-card.json` 也有两组扇叶扎进外壳约 1 毫米、供电接口没贴住这三条，这份资产锁了内容哈希，不改。
- 量法是定数网格逐层收缩，重叠区又窄又斜时会量浅；方块的倒角不计，管线拐点外侧按直圆柱的并集算。
- 量的是理想的曲面。Blender 里圆柱、车削件按 48 段、球按 48 × 24 段搭，面最多比理想曲面凹进半径的 0.21%：半径超过约 0.14 米时这个差就大过默认容差，审计说贴上了，渲出来可能有一丝缝。
- 零件词汇和「先记下真实形状、再量穿模与支撑」的思路参考了 `wheresryan22/anatomy`（MIT），实现是另写的，没有用它的代码。

## 场景包导出：Principled BSDF 输入清单

导出场景包（`export_pack.py`、`node_graph.py`）时，核心帧源认 Principled BSDF 的 10 个输入，其余 22 个输入在核心里都不起作用。下表按 Blender 5.2.3 LTS 的 `ShaderNodeBsdfPrincipled.inputs` 顺序列出全部 32 个输入，逐项对照三处依据：导出器写出的字段、`beiming/sources/core/node-caps.json` 的 `outputs` 表、以及核心读场景包的代码（`beiming/sources/core/path/src/pack.rs`、`nodegraph.rs`、`scene.rs` 与 `shaders/shader.wgsl`）。

| 输入名（`identifier`） | 类型 | 核心状态 | 导出器写出字段 | `node-caps.json`（`outputs`） | 核心读入与着色依据 |
| --- | --- | --- | --- | --- | --- |
| `Base Color` | `RGBA` | 认 | `params.baseColor`（取 RGB）、`pattern` 的 `mix.set.baseColor`、`graph.outputs.baseColor` | `baseColor`: `supported` | `pack.rs` `params()` 读入，`world_at()` 写入 `desc::Material.color`；`pattern_table()` 编入混合第 0 位；`nodegraph.rs` 写入 `o.base_color` |
| `Metallic` | `VALUE` | 认 | `params.metallic`、`pattern` 的 `mix.set.metallic`、`graph.outputs.metallic` | `metallic`: `supported` | `pack.rs` `params()` 读入，`world_at()` 写入 `desc::Material.metalness`；`pattern_table()` 编入混合第 1 位；`nodegraph.rs` 写入 `o.metallic` |
| `Roughness` | `VALUE` | 认 | `params.roughness`、`pattern` 的 `mix.set.roughness`、`graph.outputs.roughness` | `roughness`: `supported` | `pack.rs` `params()` 读入，`world_at()` 写入 `desc::Material.roughness`；`pattern_table()` 编入混合第 2 位；`nodegraph.rs` 写入 `o.roughness` |
| `IOR` | `VALUE` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 不收；`world_at()` 固定传 `ior: None`，`scene.rs` 回落为 `1.5` |
| `Alpha` | `VALUE` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 不收；`world_at()` 固定写 `opacity: 1.0`、`alpha_test: None`、`transparent: false` |
| `Thin Wall` | `BOOLEAN` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 与 `desc::Material` 均无此字段 |
| `Normal` | `VECTOR` | 认（仅连线） | `pattern` 的 `bevel`（`out: "normal"`）、`graph.outputs.normal`；未连线不写 | `normal`: `supported` | `pack.rs` `pattern_table()` 编入倒角；`nodegraph.rs` 写入 `o.N`；未连线时着色器取插值着色法线 `(*sd).N` |
| `Weight` | `VALUE` | 忽略（默认停用） | 不写出 | 未登记 | Cycles 内部权重插口，默认 `enabled = False`；`pack.rs` 与 `desc::Material` 均无此字段 |
| `Diffuse Roughness` | `VALUE` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 不收；内核按朗伯漫反射求值（`diffuse_roughness` 恒为 `0`） |
| `Subsurface Weight` | `VALUE` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 与 `desc::Material` 均无次表面散射字段 |
| `Subsurface Radius` | `VECTOR` | 忽略 | 不写出 | 未登记 | 同 `Subsurface Weight` |
| `Subsurface Scale` | `VALUE` | 忽略 | 不写出 | 未登记 | 同 `Subsurface Weight` |
| `Subsurface IOR` | `VALUE` | 忽略（仅 `RANDOM_WALK_SKIN` 启用） | 不写出 | 未登记 | 默认 `subsurface_method = RANDOM_WALK` 时 `enabled = False`，切到 `RANDOM_WALK_SKIN` 时启用；内核无次表面字段 |
| `Subsurface Anisotropy` | `VALUE` | 忽略 | 不写出 | 未登记 | 同 `Subsurface Weight` |
| `Specular IOR Level` | `VALUE` | 认 | 非默认（≠ `0.5`，精确比较）常数写 `params.specularIorLevel`（≥ 0）；连线写 `graph.outputs.specularIorLevel` | `specularIorLevel`: `supported` | `pack.rs` `params()` 读入，`world_at()` 写入材质高光等级；`nodegraph.rs` 写入 `o.specular_ior_level`，调电介质高光 F0 与等效折射率 |
| `Specular Tint` | `RGBA` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 与 `desc::Material` 均不传递高光染色，`scene.rs` 固定默认 `[1, 1, 1]` |
| `Anisotropic` | `VALUE` | 认 | 起作用（连线或常数 ≥ 单精度 `1e-5`）时，常数写 `params.anisotropic`（`[0, 1]`），连线写 `graph.outputs.anisotropic`；不起作用时不写且断开旋转与切线 | `anisotropic`: `supported` | `pack.rs` `params()` 读入；`nodegraph.rs` 写入 `o.anisotropic`；起作用时要求 `graph.outputs.tangent` 存在 |
| `Anisotropic Rotation` | `VALUE` | 认 | 仅在 `Anisotropic` 起作用时导出：非零常数写 `params.anisotropicRotation`（`[0, 1]`），连线写 `graph.outputs.anisotropicRotation` | `anisotropicRotation`: `supported` | `pack.rs` `params()` 读入；`nodegraph.rs` 写入 `o.anisotropic_rotation`，绕法线旋转切线 |
| `Tangent` | `VECTOR` | 认（仅各向异性起作用时写 `graph`） | 各向异性起作用时写 `graph.outputs.tangent`（未接线时补径向 Z 默认切线 `Default Tangent#tangent`，生成坐标由纹理空间 Mapping 补）；不起作用时不写、不报错 | `tangent`: `supported`（`tangent` 节点支持 `radial`，`uv_map` 登记 `unsupported`） | `nodegraph.rs` 写入 `o.T`（北冥世界坐标），各向异性微表面闭包读它定切线基 |
| `Transmission Weight` | `VALUE` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 不收；`world_at()` 固定传 `transmission: None`，`scene.rs` 折成 `0` |
| `Coat Weight` | `VALUE` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 不收；`world_at()` 固定传 `clearcoat: None`，`scene.rs` 折成 `0` |
| `Coat Roughness` | `VALUE` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 不收；`world_at()` 固定传 `clearcoat_roughness: None`，`scene.rs` 折成 `0` |
| `Coat IOR` | `VALUE` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 与 `desc::Material` 均无清漆折射率字段 |
| `Coat Tint` | `RGBA` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 与 `desc::Material` 均无清漆染色字段 |
| `Coat Normal` | `VECTOR` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 与 `desc::Material` 均无清漆法线字段 |
| `Sheen Weight` | `VALUE` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 与 `desc::Material` 均无光泽字段 |
| `Sheen Roughness` | `VALUE` | 忽略 | 不写出 | 未登记 | 同 `Sheen Weight` |
| `Sheen Tint` | `RGBA` | 忽略 | 不写出 | 未登记 | 同 `Sheen Weight` |
| `Emission Color` | `RGBA` | 认（仅常数支持，连线报错） | `Emission Strength > 0` 且颜色非 `[1, 1, 1]` 时写 `params.emissionColor`（取 RGB）；强度为 0 时非默认色留在 `ext["blender.unexported"]`；连线报错 | `emissionColor`: `unsupported`（自发光接节点时发光面采样口径未定） | `pack.rs` `params()` 读入，`world_at()` 写 `desc::Material.emissive`（缺省 `[1, 1, 1]`）；`nodegraph.rs` 拒绝该输出 |
| `Emission Strength` | `VALUE` | 认（仅常数支持，连线报错） | 常数 `> 0` 时写 `params.emissionStrength`，为 `0` 时不写，负值报错；连线报错 | `emissionStrength`: `unsupported`（同 `emissionColor`） | `pack.rs` `params()` 读入，`world_at()` 写 `desc::Material.emissive_intensity`（缺省 `0`）；`nodegraph.rs` 拒绝该输出 |
| `Thin Film Thickness` | `VALUE` | 忽略 | 不写出 | 未登记 | `pack.rs` `params()` 与 `desc::Material` 均无薄膜干涉字段 |
| `Thin Film IOR` | `VALUE` | 忽略 | 不写出 | 未登记 | 同 `Thin Film Thickness` |

导出检查口径：

- **默认值直接取自 Blender 节点**：`export_pack.py` 的 `principled_defaults()` 每次导出时新建临时 Principled BSDF 节点读取各插口的真实 `default_value`（用完立即清理），不手抄常数表。
- **只报真会改变 Cycles 画面的输入**：启用状态（`enabled == True`）的被忽略输入连了线、或常数值和 Blender 节点默认值不同（容差见下）时，导出器抛出带错误码 `contract.unsupported-input` 的 `GraphError`（与不支持节点走同一错误通道与退出行为），无论材质走纯常数、固定链（`pattern`）还是节点图（`graph`）；一次列出这个材质全部有问题的输入名。例外是下表的从属输入：控制它的权重全部没连线且不大于 0 时，Cycles 整层跳过，这个输入取什么值、连没连线都不影响画面，不报。权重连了线的，按可能不为零处理，从属输入照常检查。`Emission Color` 与 `Emission Strength` 仅收常数：强度连线、或强度不为零时颜色连线，报 `contract.unsupported-input`；强度为 0 时不发光，颜色的常数值照旧只记进 `ext["blender.unexported"]`、颜色连线也不报。
- **和默认值比较的容差**：只用在一处，判断核心不支持的输入是否等于默认值。核心认的输入（底色、金属度、粗糙度、法线、高光等级、各向异性、各向异性旋转、切线、自发光强度与颜色）原值写进场景包，精确比较，不用容差，导出结果与加入这项检查之前逐字节相同。核心不支持的浮点输入（`VALUE`，以及 `RGBA`、`VECTOR` 的每个分量）按 `|a − b| ≤ 4 × 2⁻²³ × max(|a|, |b|, 1)` 判为相等。插口值以单精度存储，单精度机器精度是 2⁻²³（约 1.19 × 10⁻⁷），脚本里几步单精度运算（例如 0.1 × 0.3 当作清漆粗糙度）的舍入累积不超过几个步长，4 个步长把这类误差都算作没改；量级取 `max(|a|, |b|, 1)`，让接近 0 的相消残差按约 4.8 × 10⁻⁷ 的绝对误差处理。这个量级远小于任何会被看出来的改动。布尔、整数与枚举精确比较。`Specular Tint`、`Coat Tint`、`Sheen Tint` 在 Cycles 里只读 RGB（`kernel/svm/node_types.h` 的 `SVMNodePrincipledBsdfData` 中是 `SVMInputFloat3`），只比前三个分量；`Subsurface Radius` 等 `VECTOR` 输入本来就是三个分量。默认值仍由 `principled_defaults()` 从新建节点读，不手抄。

从属输入与控制它的权重（除薄膜厚度与各向异性外，「关闭」指精确的不大于 0，不带容差；依据 Blender 5.2.3 自带的 Cycles 内核 `intern/cycles/scene/shader_nodes.cpp` `PrincipledBsdfNode::simplify_settings` / `has_nonzero_weight` 与 `intern/cycles/kernel/svm/closure.h` 的 Principled 分支；代码里是 `export_pack.py` 的 `PRINCIPLED_GATES`）：

| 控制权重 | 从属输入 | Cycles 里的跳过条件 |
| --- | --- | --- |
| `Subsurface Weight` | `Subsurface Radius`、`Subsurface Scale`、`Subsurface IOR`、`Subsurface Anisotropy` | `subsurface_weight > CLOSURE_WEIGHT_CUTOFF` 才建次表面闭包、读这几个输入 |
| `Transmission Weight` 与 `Subsurface Weight`（两者都为零） | `Thin Wall` | `thin_wall` 只在透射分支和次表面分支里读 |
| `Anisotropic`（严格小于单精度 `1e-5` 即关闭） | `Anisotropic Rotation`、`Tangent` | `PrincipledBsdfNode::has_nonzero_weight("Anisotropic")` 要求连线或常数 `≥ CLOSURE_WEIGHT_CUTOFF`（单精度 `1e-5`）；不满足时 Cycles 断开 `Anisotropic`、`Anisotropic Rotation`、`Tangent`，导出器也不导出、不报错 |
| `Coat Weight` | `Coat Roughness`、`Coat IOR`、`Coat Tint`、`Coat Normal` | `coat_weight > CLOSURE_WEIGHT_CUTOFF` 才建清漆层；光泽层用的 `mix(N, coat_normal, coat_weight)` 在权重为零时就是 `N` |
| `Sheen Weight` | `Sheen Roughness`、`Sheen Tint` | `sheen_weight > CLOSURE_WEIGHT_CUTOFF` 才建光泽层 |
| `Emission Strength` | `Emission Color` | 发光量是颜色乘强度，为零时 `is_zero(emission)` 跳过 |
| `Thin Film Thickness`（不大于单精度 0.1 纳米即关闭） | `Thin Film IOR` | 厚度不超过 `THINFILM_THICKNESS_CUTOFF`（0.1）时薄膜折射率取 0，`kernel/closure/bsdf_microfacet.h` 里的薄膜项也全部跳过；厚度本身在这个范围内（含负值）同样不影响画面，不报 |

其余被忽略输入（`IOR`、`Alpha`、`Diffuse Roughness`、`Specular Tint`，以及上表里的各个不支持权重本身）在默认材质上就参与着色，没有控制它们的权重，改值或连线照常报。旧版本 Blender 存下、带着历史默认值的材质（例如 4.5 的节点保留 `Subsurface Scale = 0.05`，5.2.3 新节点默认 0.005）在次表面权重为零时因此不报。
- **停用插口与节点枚举选项**：Blender 里 `enabled == False` 的插口（例如 `Weight`、以及默认 `subsurface_method = RANDOM_WALK` 下的 `Subsurface IOR`）在 Cycles 同步时本就不参与着色，导出器同样跳过；若切换到 `RANDOM_WALK_SKIN` 使 `Subsurface IOR` 启用，在次表面权重不为零（或连了线）时改值或连线照常报错。核心场景包固定开启多重散射能量补偿（`MULTI_GGX`），Principled BSDF 的 `distribution` 若改离默认 `MULTI_GGX`（如单次散射 `GGX`），导出器直接报 `contract.unsupported-input`，不静默切换分布；`subsurface_method` 仅在次表面权重开启时有意义（而 `Subsurface Weight` 本身已受不支持检查拦截）。
- **全默认材质逐字节不变**：被忽略输入均保持默认值且未连线（或只有权重为零的从属输入不同）时，`pack.json`（含 `ext["blender.unexported"]`）及全部二进制表与加入该检查前逐字节一致；`source.sha256` 记的是场景源文件本身的哈希，源文件不同它自然不同。
