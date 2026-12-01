# Blender 帧源

业务契约：[帧源接口](../../kernel/contracts/source/CONTRACT.md)、[场景包](../../kernel/contracts/scene-pack/CONTRACT.md)、[输出通道](../../kernel/contracts/passes/CONTRACT.md)、[目录归属](../../kernel/contracts/ownership/CONTRACT.md)。

## 两种作者模式

`host.mjs` 的 `startSource` 起常驻后台 Blender，交回 `caps`、`open`、`stop`。`caps.mjs` 声明能力；`planOpen`、`planRender` 不碰 Blender。`worker.py` 按行收 JSON，搭场景、渲各层、量元数据。

### `build-script`：镜头搭场景

不接卡、资产、叠加层。入口的 `build(ctx)` 设好透视相机，返回 `entities`。原有镜头不用改；也可用 `ctx.runtime`（同目录 `runtime.py`），额外交两个可选钩子：

```python
rt = ctx.runtime
line = rt.Timeline(ctx.fps, ctx.frames).segment('turn', 0, ctx.frames)
pins = rt.principled_indices(bsdf)
rt.set_socket(bsdf, pins['base_color'], (0.4, 0.5, 0.7, 1), 'RGBA')

def state(f):
    u = rt.trapezoid_profile(line.progress('turn', f), 0.25)
    return {'objects': {body: {'rotation_euler': (0, 0, 6.283185307 * u)}},
            'sockets': {(bsdf, pins['roughness'], 'VALUE'): 0.2 + 0.3 * u}}

return {'entities': [{'name': 'body', 'class': 'part', 'objects': [body]}],
        'state': state, 'meta': lambda f: {'readings': {'seconds': float(line.frame_to_seconds(f))}}}
```

- **时间**：`Timeline` 保留有理帧率；`segment(name,start,duration)` 是左闭右开段，`mark(name,frame)` 是一帧的标记。`span` 取两端，`frame_of` 取起点，`after(ref,duration=0)` 从终点偏移。`progress` 首帧 0、末帧 1（单帧取 1），段外夹紧。另有 `smoothstep`、`ease_in_out`。`export_events(film_id)` 将各起点导成排序的 `events/0.1` 表（时间线以全片第 0 帧为原点时直接用）。
- **状态**：`state(f)` 不读上一帧、不改场景，每次交齐同一组通道的绝对值，须能算第 −1 帧与镜头末尾的后一帧。每镜头一个 `StateKernel(state)`；`write_state_keys(scene,f,kernel)` 只求 `f−1, f, f+1`，替换受管曲线，停到 `f`。物体用 Blender 局部 `location`、`rotation_euler`／`rotation_quaternion`、`scale` 或行优先 4×4 TRS `matrix`；可见性用 `hide_render`、`hide_viewport`。`to_blender`、`to_beiming` 给位置换轴。
- **材质**：`principled_indices(node)` 从实际节点的 RNA 标识和类型生成常用插口序号表，不依赖界面语言。`socket_in/out(node,idx,expected_type)`、`set_socket`、`link_sockets(tree,src,i,dst,j)` 遇到越界或错类型报 `ValueError`。
- **元数据**：`meta(f)` 只交 `texts: [{id?, text, bbox2d}]`（基准画幅像素）、`anchors: {'实体#锚点': [x,y,z]}`（北冥 Y-up 世界坐标）、`readings: {名称: 有限数}`，也可交 `MetaCollector`，用 `add_anchor(key,pos,blender=True)` 自动换轴。worker 按画幅缩放文字框，用实测相机投影锚点。`texts` 空时为 `null`。`origin.shot` 按帧标记 `entities.*.anchors`、`texts`、`readings`。

### `cards-data`：固定脚本装载

镜头不写代码。通过 `startSource({ cards })` 提供卡目录，才声明这个模式。node 检查输入、解参数和卡的次序，数据卡在求值核里跑；`loader.py` 与 `assets.py` 在 Blender 里完成其余步骤：

1. `assets`：载入镜头资产；别名是装配体，零件名为 `<别名>.<零件名>`。全片资产到卡调 `ctx.assets.load` 才载，零件不进实体表。
2. `tracks`：按书写顺序求数据轨道，目前只写 `tracks.camera`。相机样条的 `look` 写实体名时，先量逐帧世界包围盒，相机朝盒中心看。
3. `create`：按 `ports.order` 建卡；叠加层实例排在镜头自己的卡之后。
4. `collect`：选相机（轨道 → 相机类卡 → 宿主备的原点相机，朝 −Z，竖直视场角 40 度），汇总实体并标角色。
5. `state`：出第 f 帧现算相邻三个整帧的轨道，`blender.state-keys` 写键，`blender.cycles` 定渲染器、降噪器与快门起点。草稿低采样加降噪，终稿取 `tiers.final.samples`。
6. `meta`：量元数据并进卡读数。装载次序、相机来历、卡实例与合并后的名字记在 `ext["blender.load"]`。

检查次序见帧源接口 5.14：模式不支持报 `contract.unsupported-mode`，缺锁报 `env.lock-required`，卡、资产或轨道不合报 `contract.unsupported-input`。

## 场景包导出：材质

`session.exportScenePack` 写 `scene-pack/0.1`（`export_pack.py`）。每个材质的表面必须直接接原理化 BSDF，它的输入按下面的次序写：

- **都是常数**：写进 `params`，和以前一样。
- **「倒角加勾线」固定链**（倒角 → 法线，AO → 平滑阶梯 → MixRGB／线性映射 → 底色、金属度、粗糙度）：照旧写成图案节点 `pattern`。已有的场景包逐字节不变。
- **别的接法**：整棵树写成节点图 `graph`（场景包契约 3.5「节点图」，`node_graph.py`），不再写 `pattern`；两样不同时出现。被节点接走的参数在 `params` 里仍写插口上留着的常数（契约的必填项）。

写 `graph` 只认核心的节点能力表 `../core/node-caps.json`：节点类型、选项取值、输出口都照表里的名字写，每个输入写全（接了线写连线，没接线写插口上的常数，颜色只写 RGB）。转接点折叠掉；节点组（含嵌套）展开，节点名写成 `组节点名/节点名`；静音节点照 Blender 的直通规则接到它直通的那个输入上，没有直通的输入就报错；直通的输入或转接点悬空时，下游当自己没接线；没连到原理化 BSDF 的节点不写。

写出的图要和 Cycles 对同一棵树算出的一样，导出器在几处补节点（`id` 带 `#`）：

- **物体坐标**：场景包的网格是换成 Y 朝上之后的坐标，纹理坐标节点后面补一个绕 X 转 90 度的 Mapping（`<id>#blender-axes`），把轴换回 Blender 的物体空间。用到物体坐标的网格不预乘缩放（别的网格照旧把缩放的立方根乘进顶点），核心用实例矩阵的逆变换取到的就是 Blender 的物体坐标，带缩放、旋转的物体上纹理的密度、朝向与凹凸的偏导都对得上。
- **类型转换**：每经过一处插口（组接口、转接点、静音直通）照 Cycles 换一次类型（浮点到颜色或向量三个分量都取它，颜色到浮点取亮度，向量到浮点取平均）。核心只在最后的输入上从源头的类型直接换一次，两者不同时补一个恒等节点把中间的类型落下来（浮点 `#float` 是加 0 的数学节点，向量 `#vector` 是乘 1 的向量数学节点，颜色 `#color` 是系数为 0 的混合节点）。常数在导出时照同样的规则换好。
- **常数法线**：经节点组等直通到常数的法线写成一个乘 1 的向量数学节点，不当成没接线。

导出时就报错、不悄悄跳过：表里没有的节点类型报 `contract.unknown-node`；登记为不支持的节点、选项取值、输出口，表外的输入接了线（含凹凸、倒角、AO 的 Normal 输入，凹凸的 Filter Width），噪声的向量输入没接线（Blender 这时取生成坐标），物体坐标取了别的物体，Principled 上表外的输入或自发光接了节点，静音或无效的连线，连线成环（含只有转接点的环），浮点、颜色、向量以外类型的插口，超过能力表 `limits` 的节点数或连线链长度，自发光材质又用了物体坐标，都报 `contract.unsupported-input`，信息里写材质名和节点名。编出的着色代码的大小上限（`wgslBytes`）导出时算不了，留给核心读入时报。

测试：`node-graph.test.mjs` 用假节点对象测映射与每种报错，不要 Blender；`export-graph.test.mjs` 在真 Blender 里建材质、导出、过契约校验，再用编好的核心渲染程序 `pack-info` 读一遍（没有编好的程序时只跳过这一步并写明原因）。

## 场景查询

`session.query(f, q)` 在局部整帧回答 `bbox3d`、`anchor`、`intersect`、`contact`、`belowGround`。`of: ['part.*']` 可检查装配，每次最多 50 项。见[量测细则](DETAILS.md)。

拼装用 `bake.mjs` 的 `bakeAssembly` 预先求解，`assembly.dsl` 在渲染时只应用矩阵。见[配方与烘焙接口](DETAILS.md#拼装烘焙)。

## 资产与自检

支持 `kit-spec`、glTF、STL 和 `.blend` 资产。形状表和渲染前审计见[资产装载细则](DETAILS.md#资产装载)。

`node --test beiming/sources/blender/*.test.mjs` 测装载、运行库与实渲；`node --test beiming/cards/blender-cards.test.mjs` 测机制卡与 `s01`。没有 Blender 只跳过实渲；按 `BEIMING_BLENDER`、macOS 应用目录、`PATH` 找可执行文件。
