# 北冥同化风格工艺库（119 式）

> **解决什么**：将 119 种覆盖插画速写、传统贴金与版画、平面排版、硬核工程图解、漫画与胶片暗房、屏幕点阵与发光线条、以及三维微缩与科学仪器实证的视觉风格，按北冥引擎的外来方法论吸收纪律完成**源码级脱敏、净室重写与架构同化**，形成可直接指导 `films/<名字>/` 创作与 `STYLE-LOCK` 落盘的工艺手册与机器可读目录（[catalog.json](catalog.json)）。
> **怎么用**：先读本页 §1「跨风格制作与同化方法论」掌握六条共性铁律，再从 §2「119 式总索引」按题材与媒介直达对应分册章节；所有新片仍遵守仓库根 [AGENTS.md](../../../../AGENTS.md) 与路线总指引 [routes/README.md](../../../README.md)。
> **与 C 路线 86 式固定快照的关系**：[routes/c-style/STYLES.md](../../../c-style/STYLES.md) 记录的 86 式绑定只读第三方固定快照（不改动快照与锁文件）；本目录 119 式为**北冥自己的工艺规范与风格卡**，不复用上游目录编号、色值常量、角色设定、源码、文档原文、提示词、字体或成片素材。

---

## 1. 跨风格制作与同化方法论

将外来风格转化为北冥仓库内可稳定复现、可过机器 QA 的生产级风格，必须先完成以下六项结构性同化：

### 1.1 先立媒介物理规律，再写着色与绘制
- 每种风格的核心不在于「加一层滤镜」，而在于它在真实世界中的物理工序：彩铅依赖纸齿截断、金箔依赖方片倾角只反金光、波普与 1-bit 依赖锚定物体/纸面的网点与抖动阈值、安检 X 光与热成像依赖穿行厚度或发射率辐射方程、笔式绘图仪依赖真实梯形加减速。
- 若把某式落到 A 路线执行，务必遵守 [craft/README.md §6](../README.md#6-c-方法落到-a-路线的对照表)：**先关闭北冥默认后期（Kuwahara、屏幕墨线、宣纸底纹）证明风格本体成立**，再按本风格的物理要求定制独立 pass，避免把任何风格都染成默认水墨味。

### 1.2 色彩职责锁（Role over Hex）
- 除纯双色（1-bit 点阵）或单一物理温标（热成像）外，所有风格都将配色抽象为「底色 + 结构墨 + 有限系统色 + 唯一语义强调色」，在 OKLCH 感知空间按明度与彩度分档，不写死外部固定十六进制色表。
- 强调色写入画风锁定（[STYLE-LOCK.md](../../templates/STYLE-LOCK.md)）时，必须明确 `only` 与 `never`（例如：马克笔的红只给未知与答案、说明书的黄只给本步新增件、示波器的琥珀只给测量游标、热成像的绿只给超温等温线、小人模拟实验的独立强调色只给资源与奖励）。
- 凡涉及画面分离度，按 [VISUAL-DESIGN.md](../../VISUAL-DESIGN.md) 核验 OKLab 明度差，防止强调色沉入暗底或主体与背景糊成一片。

### 1.3 单一整数帧时钟与分层节拍
- 任何作品一律以 `films/<名字>/film.json`（v2）的整数帧镜头表与事件表为唯一时间源，页面通过 `engine/production/timeline.js` 的 `pageTiming` 与 `engine/core/tempo.js` 读时间，**严禁在代码里手写散落秒数**。
- **分层时钟纪律**：相机运动通常保持一拍一平滑（仅胶片直刻等特例同步步进），手绘沸腾、纸偶换姿与蜡笔重绘通过 `engine/core/clock.js` 的 `hold(f, n)` 锁定在一拍二（12 或 15 张/秒），且文字一般永不沸腾以保可读。
- **纯函数确定性**：无论多智能体模拟、弹簧骨骼还是绘图仪步进，`window.render(t)` 必须对任意时刻 `t` 可乱序独立重渲（模拟与弹簧须预先离线烘焙轨迹，或从每镜起点确定性积分），以便通过 `npm run determinism` 与多 worker 分段渲染。

### 1.4 屏上语言、字幕与读字门禁
- **语言跟着作品走**：单语作品只排该语种一行（占主行位置与字号）；双语作品主语在上、次语在下，换语种时选用同气质开源（OFL）字体子集，保留原有字号、安全区与入场语法。
- **烧录字幕与外挂文件隔离**：字幕已烧入画面时，若另行导出外挂字幕，命名应与成片视频名区分（如 `subtitles_zh.srt`），避免桌面播放器叠加载入造成双层重影。
- **读字与安全区 QA**：所有需观众读懂的文字统一通过 `window.TEXTS(t)` 上报，满足中文 ≥ 34 px（1080p 下）、停留时长公式与安全区留白；仅「文字闪切」的短瞬闪字卡与「表格动画」的微缩格值允许作为非正文肌理/复现词，其余均须过 `tools/qa` 硬门。

### 1.5 纯代码绘制、AI 图像生成与真实数据红线
- **三类绘制模式明确分流**：
  1. **纯代码绘制（28 式）**：Canvas 2D、SVG、WebGL2/Three.js 或离屏程序化渲染，零外部图片依赖。
  2. **合规实景/公开数据驱动（2 式 + 2 式可选）**：`复古版画拼贴`与`双重曝光`依赖自有或 CC0/公有领域影像；`流场风线`与`立体地图解说`依赖真实公开气象/高程/卫星数据——严禁抓取受限商业地图瓦片或伪造假数据，凡涉中国区域须严格遵守 [VISUAL-DESIGN.md §7.4](../../VISUAL-DESIGN.md) 国家标准地图规范。
  3. **需要图像生成底座（3 式）**：`文字闪切`、`搞笑历史卡通`、`黑白漫画分格`的角色或分格原画依赖用户提供的图像生成或既有美术设定（不以简陋代码占位画充当角色）。凡含 AI 生成内容，**必须按 D11 规范（[aigc.md](../../../../docs/rights/aigc.md)）在 `film.json`、`CREDITS`、片尾与成片元数据做完整显隐式标识**。
- **去品牌与去商标脱敏**：界面类风格（表格动画、安检 X 光、热成像、示波器、说明书）一律自绘通用工程外框，严禁仿冒商业软件图标、真实厂商界面、真实品牌商标或受保护第三方角色形象。

### 1.6 声画同源与北冥交付门禁
- 页面通过 `window.EV` 导出动作、落笔、扫描、撞击与数据跃变事件，交由 `engine/audio/`（`cues.py`、`director.py`、`foley.py`、`procedural.py`、`editorial.py`、`cuecheck.py`）生成拟音、配乐与旁白避让（旁白高出配乐约 9–10 dB RMS，配乐在 300 Hz–4 kHz 动态让位）。
- 成片按 D07 默认交付规格统一封装至 **−14 LUFS（±1 LU）、真峰值 ≤ −1.0 dBTP、完整 BT.709 有限范围标记**；关键高反差二值点阵（`1-bit 点阵`）务必走无损中间帧与单次高质量编码防边缘发灰。
- 代理检查通过（`npm run film -- qa` exit 0）不等于交付；人工审片模式仍须走完 look → animatic → final 三道闸并记录用户原话。

---

## 2. 119 式总索引

按六大视觉工艺家族分组，全部元数据同步收录于机器可读目录 [catalog.json](catalog.json)。

### 2.1 绘画插画与速写板书（17 式）→ [sketch-and-illustration.md](sketch-and-illustration.md)

| 北冥编号 | 风格名 | 核心媒介特征 | 推荐路线与执行面 | 建议帧率 / 节拍 | 素材边界 |
|---|---|---|---|---|---|
| `bm/colored-pencil-cutaway` | [彩铅科普插画](sketch-and-illustration.md#colored-pencil-cutaway) | 3D 剖面重绘为纸齿四层彩铅 + 铅笔圆圈放大镜 | A / C · WebGL2 + 2D | 24 fps · 轮廓一拍二 | 纯代码 |
| `bm/dotgrid-sketchnote` | [视觉笔记](sketch-and-illustration.md#dotgrid-sketchnote) | 点阵纸三工具（针管笔/三阶灰/唯一黄）随笔运镜终成海报 | C · Canvas 2D / 离屏 | 24 fps · 线一拍二 | 纯代码 |
| `bm/curve-stick-figure` | [火柴人讲解](sketch-and-illustration.md#curve-stick-figure) | 暖纸等粗曲线小人 + 切线连续牵手 + 单一红橙脉冲 | C · Canvas 2D / 离屏 | 60 fps · 一拍一 | 纯代码 |
| `bm/stylus-offset-sketch` | [平板速写讲解](sketch-and-illustration.md#stylus-offset-sketch) | 奶白画布纸齿铅笔线 + 错位叠乘色块 + 双指手势运镜 | C · Canvas 2D / WebGL2 | 24 fps · 不沸腾 | 纯代码 |
| `bm/tri-ink-marker` | [马克笔白纸速写](sketch-and-illustration.md#tri-ink-marker) | 哑光白纸一页一题 + 墨密度透射 + 黑建/蓝已知/红未知 | C · Canvas 2D / 离屏 | 24 fps · 线一拍二 | 纯代码 |
| `bm/slate-dust-lecture` | [石板粉尘板书](sketch-and-illustration.md#slate-dust-lecture) | 深色板面粉末笔迹逐笔写出 | C · 2D + offscreen-c2d | 30 fps · 一拍一 | 纯代码 |
| `bm/wax-stroke-storybook` | [蜡笔涂抹绘本](sketch-and-illustration.md#wax-stroke-storybook) | 粗蜡笔涂抹的儿童故事页 | C · 2D + offscreen-c2d | 24 fps · 画出来的线、涂色、表情替换与 | 纯代码 |
| `bm/palette-knife-thick` | [刮刀厚涂](sketch-and-illustration.md#palette-knife-thick) | 刮刀堆出厚实颜料肌理的画面 | C · 2D | 24 fps · 全片一拍一 24 fps 不 | 纯代码 |
| `bm/brush-bleed-rice` | [宣纸晕染](sketch-and-illustration.md#brush-bleed-rice) | 毛笔蘸墨在留白宣纸上晕开 | C · 2D + offscreen-c2d | 24 fps · 镜头、行笔、晕开、墨圈与鹏的 | 纯代码 |
| `bm/diagonal-storybook-rooms` | [斜角剖屋绘本](sketch-and-illustration.md#diagonal-storybook-rooms) | 斜角视图的剖开房间故事页 | C · 2D + offscreen-c2d | 30 fps · 30 帧一拍一：人走、箱子传 | 纯代码 |
| `bm/unbroken-stroke-trace` | [一笔不断线](sketch-and-illustration.md#unbroken-stroke-trace) | 一条连续线不抬笔画完整图 | C · 2D | 24 fps · 全片一拍一：整片是一次不抬笔 | 纯代码 |
| `bm/reportage-stroke-tint` | [街头速写淡彩](sketch-and-illustration.md#reportage-stroke-tint) | 快速钢线勾街景再淡淡上色 | C · 2D | 24 fps · 人物、水柱与落款按一拍二换抖 | 纯代码 |
| `bm/wet-pigment-bloom` | [湿润颜料晕](sketch-and-illustration.md#wet-pigment-bloom) | 颜料在湿纸上扩散的透明色 | C · 2D | 60 fps · 全片一拍一 60 fps 不 | 纯代码 |
| `bm/felt-erase-lesson` | [擦写板书讲解](sketch-and-illustration.md#felt-erase-lesson) | 马克笔边画边擦的讲解画面 | C · 2D + offscreen-c2d | 24 fps · 一拍一 | 纯代码 |
| `bm/redrawn-each-frame` | [逐帧重绘](sketch-and-illustration.md#redrawn-each-frame) | 每帧重画造成的抖动手绘 | C · 2D | 30 fps · 30 fps 输出、每秒 1 | 纯代码 |
| `bm/single-weight-contour` | [等粗轮廓线](sketch-and-illustration.md#single-weight-contour) | 统一粗细的线条轮廓动画 | C · 2D + offscreen-c2d | 30 fps · 全片一拍一 | 纯代码 |
| `bm/dry-brush-scroll` | [飞白卷轴](sketch-and-illustration.md#dry-brush-scroll) | 枯笔飞白与卷轴留白的山水 | C / A · 2D + offscreen-c2d | 30 fps · 全片一拍一平滑多深度视差推镜 | 纯代码 |

### 2.2 传统工艺、印刷版画与平面排版（27 式）→ [print-craft-and-flat.md](print-craft-and-flat.md)

| 北冥编号 | 风格名 | 核心媒介特征 | 推荐路线与执行面 | 建议帧率 / 节拍 | 素材边界 |
|---|---|---|---|---|---|
| `bm/goldleaf-miniature` | [金箔彩绘](print-craft-and-flat.md#goldleaf-miniature) | 矿物平涂 + 铅白点线 + 方片真金箔独立受光闪耀 | C · Canvas 2D + WebGL2 | 30 fps · 一拍一 | 纯代码 |
| `bm/halftone-pop-wall` | [波普艺术](print-craft-and-flat.md#halftone-pop-wall) | 纸面 45° 粗网点 + 红黄蓝三版错位 + 整墙盖章翻色 | C · Canvas 2D + WebGL2 | 24 fps · 踩拍盖印 | 纯代码 |
| `bm/cutout-etching-collage` | [复古版画拼贴](print-craft-and-flat.md#cutout-etching-collage) | 撕边彩纸 + 毛白边剪片定格 + 纸厚双影 + 铜版数据刻线 | C · Canvas 2D + 离线烘焙 | 24 fps · 纸片一拍二 | CC0/公有领域图源 |
| `bm/bauhaus-area-grid` | [包豪斯几何](print-craft-and-flat.md#bauhaus-area-grid) | 浅哑光纸六职责平涂 + 真实面积几何 + 可伸缩构造网格 | C · Canvas 2D / 离屏 | 30 fps · 一拍一 | 纯代码 |
| `bm/log-scale-voyage` | [扁平尺度漫游](print-craft-and-flat.md#log-scale-voyage) | 深夜蓝硬边双阶平涂 + 镜头眼向导 + 对数跨量级尺度标尺 | C · Canvas 2D / SVG | 24 fps · 一拍一 | 纯代码 |
| `bm/mincho-flash-cut` | [文字闪切](print-craft-and-flat.md#mincho-flash-cut) | 短帧明朝巨字瞬闪卡 + 红黑白三色 + 符号建筑 + 剪影甩头 | C · Canvas 2D / 离屏 | 30 fps · 强拍快切 | 需角色原画（AI 须标 D11） |
| `bm/sunset-silhouette-beat` | [剪影律动](print-craft-and-flat.md#sunset-silhouette-beat) | 饱和日落水光纯黑侧影踩拍换姿 + 高潮定格唯天色沉降 | C / A · Canvas 2D + WebGL2 | 30 fps · 踩拍定姿 | 纯代码 |
| `bm/knife-cut-block` | [黑版木刻](print-craft-and-flat.md#knife-cut-block) | 整块墨黑版上刻白刀痕 + 奶白纸边 + 单一暖橙点缀 | C · 2D | 24 fps · 人物物件一拍二带停顿 | 纯代码 |
| `bm/brass-fan-motif` | [黄铜扇形纹饰](print-craft-and-flat.md#brass-fan-motif) | 对称扇形与金线的几何装饰 | C · 2D | 24 fps · 每分钟 120 拍 | 纯代码 |
| `bm/burin-hatch-plate` | [刻刀排线铜版](print-craft-and-flat.md#burin-hatch-plate) | 细密排线刻出的单色版画 | C · 2D | 24 fps · 一拍一连续运动：刻刀与每根刻 | 纯代码 |
| `bm/dot-screen-casefile` | [网点案卷](print-craft-and-flat.md#dot-screen-casefile) | 褪色网点印刷的旧案卷页面 | C · 2D | 30 fps · 30 fps 一拍一平滑运动 | 纯代码 |
| `bm/diagonal-slab-collision` | [斜块冲撞剪辑](print-craft-and-flat.md#diagonal-slab-collision) | 斜切色块与大字的对撞蒙太奇 | C · 2D | 24 fps · 一百二十拍每分钟 | 纯代码 |
| `bm/confetti-shape-stage` | [彩屑几何舞台](print-craft-and-flat.md#confetti-shape-stage) | 撞色几何碎片搭成的小舞台 | C · 2D + offscreen-c2d | 60 fps · 60 fps 一拍一 | 纯代码 |
| `bm/backlit-cutout-box` | [背光镂空盒](print-craft-and-flat.md#backlit-cutout-box) | 多层镂空片背后打光的灯箱 | C · 2D | 30 fps · 一拍一 | 纯代码 |
| `bm/scarlet-lattice-cut` | [红色镂花](print-craft-and-flat.md#scarlet-lattice-cut) | 单色红镂花对称贴窗纹样 | C · 2D | 24 fps · 每分钟 144 拍 | 纯代码 |
| `bm/figure-sign-loop` | [标识小人循环](print-craft-and-flat.md#figure-sign-loop) | 极简标识小人做循环动作 | C · 2D + offscreen-c2d | 24 fps · 一拍一踩拍循环：每个动作两拍 | 纯代码 |
| `bm/scroll-sheet-pan` | [卷轴长摇](print-craft-and-flat.md#scroll-sheet-pan) | 一张长版面不断镜头地摇过 | C · 2D | 30 fps · 镜头一拍一不断地摇 | 纯代码 |
| `bm/spot-color-drum` | [专色滚筒印](print-craft-and-flat.md#spot-color-drum) | 两三种专色错位叠印的颗粒画 | C · 2D | 24 fps · 24 fps | 纯代码 |
| `bm/hinged-hide-screen` | [关节皮偶幕](print-craft-and-flat.md#hinged-hide-screen) | 关节人偶在亮幕后的剪影表演 | C · 2D | 24 fps · 24 fps 一拍一 | 纯代码 |
| `bm/stencil-layer-landscape` | [丝网套色招贴](print-craft-and-flat.md#stencil-layer-landscape) | 大色块镂版叠色的风景画面 | C · 2D | 24 fps · 24 fps | 纯代码 |
| `bm/leaded-pane-jewel` | [铅条镶嵌窗](print-craft-and-flat.md#leaded-pane-jewel) | 黑铅条分隔的彩色透光窗格 | C · 2D | 24 fps · 光带、日色与镜头一拍一 | 纯代码 |
| `bm/grotesk-grid-kinetic` | [网格无衬线动字](print-craft-and-flat.md#grotesk-grid-kinetic) | 无衬线大字在严格网格上运动 | C · 2D + offscreen-c2d | 24 fps · 一拍一平滑运动 | 纯代码 |
| `bm/woodblock-wave-tint` | [浪纹木版彩画](print-craft-and-flat.md#woodblock-wave-tint) | 墨线加平涂色的日式木版风 | C · 2D | 24 fps · 画面大部分静止 | 纯代码 |
| `bm/smooth-vector-blobs` | [平滑矢量图形](print-craft-and-flat.md#smooth-vector-blobs) | 无描边圆润色块的矢量动画 | C · 2D | 30 fps · 一拍一流畅 | 纯代码 |
| `bm/diecut-label-slap` | [描边贴纸弹出](print-craft-and-flat.md#diecut-label-slap) | 白描边贴纸依次弹出贴上 | C · 2D | 30 fps · 一拍一流畅 | 纯代码 |
| `bm/torn-scrap-pasteup` | [撕边剪贴](print-craft-and-flat.md#torn-scrap-pasteup) | 撕边碎片拼贴并轻微抖动 | C · 2D | 30 fps · 每秒 12 张定格（30 f | 纯代码 |
| `bm/primary-form-sheet` | [原色构成海报](print-craft-and-flat.md#primary-form-sheet) | 圆方三角原色构成的版面 | C · 2D + offscreen-c2d | 30 fps · 120 BPM 一拍一块翻板 | 纯代码 |

### 2.3 线稿图解与工程示意（14 式）→ [technical-diagrams.md](technical-diagrams.md)

| 北冥编号 | 风格名 | 核心媒介特征 | 推荐路线与执行面 | 建议帧率 / 节拍 | 素材边界 |
|---|---|---|---|---|---|
| `bm/cad-cutaway-lines` | [线稿剖面图解](technical-diagrams.md#cad-cutaway-lines) | 毫米级 3D 实时转三级墨线 + 亚像素短快门抗闪 + 单色通路 | A / C · WebGL2（Three.js） | 24 fps · 一拍一 | 纯代码 |
| `bm/system-coded-mech` | [分色机械图解](technical-diagrams.md#system-coded-mech) | 真齿比 3D 机械 + 系统功能分色 + 自身深色描边 + 球波染色 | A / C · WebGL2（Three.js） | 24 fps · 主时钟变速 | 纯代码 |
| `bm/ortho-assembly-guide` | [说明书插画](technical-diagrams.md#ortho-assembly-guide) | 45° 正交真等距纯线白件 + 安全黄标新件 + 图形步骤符号 | C · Canvas 2D / 离屏 | 30 fps · 一拍一 | 纯代码 |
| `bm/flatbed-pen-plotter` | [笔式绘图仪](technical-diagrams.md#flatbed-pen-plotter) | 实体机台单线排线真笔速 + 笔架换笔 + 节拍跳剪延时 | A / C · WebGL2（Three.js） | 30 fps · 真速跳剪 | 纯代码（实测地形需注源） |
| `bm/cutaway-factory-flow` | [流水线图解](technical-diagrams.md#cutaway-factory-flow) | 正立面剖壳工厂 + 管道颜色即图例 + 工位铭牌到站开工 | C · Canvas 2D / SVG | 24 fps · 传送带恒动 | 纯代码 |
| `bm/cyan-sheet-drafting` | [青底白线图纸](technical-diagrams.md#cyan-sheet-drafting) | 青底白线的静态工程图纸 | C · 2D + offscreen-c2d | 24 fps · 一拍一层按制图顺序画出 | 纯代码 |
| `bm/trace-solder-pcb` | [焊点走线板](technical-diagrams.md#trace-solder-pcb) | 绿板铜走线与焊点的电路图 | C · 2D + offscreen-c2d | 30 fps · 一拍一 | 纯代码 |
| `bm/annotated-chart-story` | [标注图表叙事](technical-diagrams.md#annotated-chart-story) | 图表逐步标注讲述数据故事 | C · 2D | 24 fps · 一拍一逐点落笔：120 BP | 纯代码 |
| `bm/cube-district-facts` | [立方街区图表](technical-diagrams.md#cube-district-facts) | 等角方块街区上标注数据 | C · 2D + offscreen-c2d | 24 fps · 逐帧 24 fps 一拍一： | 纯代码 |
| `bm/exploded-parts-callout` | [零件爆炸标注](technical-diagrams.md#exploded-parts-callout) | 零件沿轴线散开并标注名称 | C / D · 2D | 24 fps · 一拍一 | 纯代码 |
| `bm/octilinear-route-chart` | [折线路线图](technical-diagrams.md#octilinear-route-chart) | 四十五度折线的站点路线图 | C · 2D + offscreen-c2d | 30 fps · 十秒一个连续镜头 | 纯代码 |
| `bm/evidence-chart-replay` | [证据地图复盘](technical-diagrams.md#evidence-chart-replay) | 现场视频与地图交叉的复盘 | C · 2D + offscreen-c2d | 30 fps · 一拍一 | 纯代码 |
| `bm/newsprint-stat-column` | [报版数据栏](technical-diagrams.md#newsprint-stat-column) | 报刊版面里的图表与大数字 | C · 2D + offscreen-c2d | 30 fps · 一拍一对数缩放镜头巡游 | 纯代码 |
| `bm/navy-draft-callout` | [深蓝制图标注](technical-diagrams.md#navy-draft-callout) | 深蓝底细线标注的动态图纸 | C / A · 2D + WebGL2 | 30 fps · 30 fps 一拍一无沸腾 | 纯代码 |

### 2.4 卡通分格与胶片暗房（16 式）→ [cartoon-and-film.md](cartoon-and-film.md)

| 北冥编号 | 风格名 | 核心媒介特征 | 推荐路线与执行面 | 建议帧率 / 节拍 | 素材边界 |
|---|---|---|---|---|---|
| `bm/paper-puppet-chronicle` | [搞笑历史卡通](cartoon-and-film.md#paper-puppet-chronicle) | 印刷古地图 + 分脚钉纸偶 + 实体剪贴补丁 + 漫画页运镜 | C · Canvas 2D + 离线抠件 | 24 fps · 纸偶一拍二 | 需纸偶原画（AI 须标 D11）+ 合规地图 |
| `bm/mono-screentone-manga` | [黑白漫画分格](cartoon-and-film.md#mono-screentone-manga) | 零灰阶 45° 网点 + 分格墨入剪辑 + 唯一专色 + 沸腾砸字 | C · Canvas 2D + 网点预处理 | 24/30 fps · 效果沸腾 | 需分格原画（AI 须标 D11） |
| `bm/direct-film-etch` | [胶片直刻](cartoon-and-film.md#direct-film-etch) | 黑乳剂钢针手刻热点 + 排线代亮面 + 透明染液透光晕 | C · Canvas 2D + WebGL2 | 30 fps · 一拍二 15 张/秒 | 纯代码 |
| `bm/darkroom-double-exp` | [双重曝光](cartoon-and-film.md#darkroom-double-exp) | 活态脊线形变剪影窗口 + 双速视差黑白照片 + 暖灯与内外套准 | A / C · WebGL2 片元合成 | 24/30 fps · 一拍一 | CC0/公有领域影像与剪影 |
| `bm/plasticine-stopframe` | [彩泥定格](cartoon-and-film.md#plasticine-stopframe) | 哑光手捏彩泥 + 局部指纹 + 逐张重抖的定格节拍 | C · 2D | 24 fps · 每秒 12 张一拍二定格 | 纯代码 |
| `bm/camcorder-yellow-corridor` | [黄廊手持录像](cartoon-and-film.md#camcorder-yellow-corridor) | 黄色空走廊的手持摄像机画面 | C · 2D | 24 fps · 一镜到底 24 帧手持：步行 | 纯代码 |
| `bm/retro-acetate-airbrush` | [复古赛璐璐喷绘](cartoon-and-film.md#retro-acetate-airbrush) | 赛璐璐加喷枪渐变的旧动画 | C · 2D | 24 fps · 人物与道具一拍二（12 张/ | 纯代码 |
| `bm/timelapse-street-rush` | [延时街景快剪](cartoon-and-film.md#timelapse-street-rush) | 延时街景按节拍快速剪接 | C · 2D | 30 fps · 120 拍每分钟、一拍 15 | 纯代码 |
| `bm/bouncy-quiz-stage` | [弹跳答题台](cartoon-and-film.md#bouncy-quiz-stage) | 高饱和扁平色块的抢答舞台 | C · 2D | 30 fps · 每分钟 150 拍、一拍 1 | 纯代码 |
| `bm/boxy-vector-retro` | [方块复古卡通](cartoon-and-film.md#boxy-vector-retro) | 五十年代几何化人物的平涂卡通 | C · 2D | 24 fps · 每分钟 120 拍、一拍 1 | 纯代码 |
| `bm/jittery-reel-bulletin` | [抖动旧闻片](cartoon-and-film.md#jittery-reel-bulletin) | 划痕抖动的黑白旧新闻影片 | C · 2D | 24 fps · 热舞乐队拍点剪辑（默认每分钟 | 纯代码 |
| `bm/noodle-limb-bounce` | [软管肢体弹跳](cartoon-and-film.md#noodle-limb-bounce) | 圆眼睛软管手脚的老式卡通 | C · 2D | 24 fps · 乐队拍子是时钟：每拍为偶数整 | 纯代码 |
| `bm/chunky-outline-sitcom` | [粗描边科幻喜剧](cartoon-and-film.md#chunky-outline-sitcom) | 粗描边明亮色块的科幻小品 | C · 2D | 24 fps · 人物姿势、嘴型、眨眼、紧张抖 | 纯代码 |
| `bm/title-card-flicker` | [字卡闪烁默片](cartoon-and-film.md#title-card-flicker) | 黑白闪烁画面与手写字卡 | C · 2D | 24 fps · 按 24 帧印出 | 纯代码 |
| `bm/spiral-cutout-opener` | [螺旋剪影片头](cartoon-and-film.md#spiral-cutout-opener) | 剪影人物与旋转图形的片头 | C · 2D | 24 fps · 人物、鱼与落字一拍二（各自对 | 纯代码 |
| `bm/bubble-lettering-burst` | [气泡花字](cartoon-and-film.md#bubble-lettering-burst) | 描边花字配音效炸出屏幕 | C / A · 2D + WebGL2 | 30 fps · 30 fps 一拍一高弹过冲 | 纯代码 |

### 2.5 屏幕像素与发光线条（22 式）→ [screen-and-luminous.md](screen-and-luminous.md)

| 北冥编号 | 风格名 | 核心媒介特征 | 推荐路线与执行面 | 建议帧率 / 节拍 | 素材边界 |
|---|---|---|---|---|---|
| `bm/formula-grid-sheet` | [表格动画](screen-and-luminous.md#formula-grid-sheet) | 通用手绘表格窗口 + 宽单元格像素 + 条件格式波纹与整格飞排 | C · Canvas 2D / 离屏 | 24 fps · 离散格跳 | 纯代码 |
| `bm/bilevel-dither-3d` | [1-bit 点阵](screen-and-luminous.md#bilevel-dither-3d) | 半分整数倍严格双色 3D + 物体锚定 Bayer/误差扩散/半调切换 | A / C · WebGL2（Three.js） | 30 fps · 无损单编 | 纯代码 |
| `bm/conserved-bokeh-swarm` | [萤火光点](screen-and-luminous.md#conserved-bokeh-swarm) | 守恒粒子池 + 五级散景金字塔 + 180° 光轨 + 零硬切流变 | C / A · WebGL2 / Python | 60 fps · 一拍一 | 纯代码 |
| `bm/vector-flow-chart` | [流场风线](screen-and-luminous.md#vector-flow-chart) | 暖纸航海底图 + 世界锚定 LOD 流线 + 流速彗星笔划与阈值暖阶 | C / A · WebGL2 + 2D | 30 fps · 永动连续 | 公开气象/高程数据 + 合规地图 |
| `bm/phosphor-scope-math` | [示波器数学](screen-and-luminous.md#phosphor-scope-math) | 矢量磷绿电子束 + 5 倍缩放标尺 + 实算同步读数 + 琥珀游标 | C · 矢量 + 多级辉光合成 | 24/30 fps · 子帧余晖 | 纯代码 |
| `bm/wet-street-neon` | [霓虹灯管](screen-and-luminous.md#wet-street-neon) | 圆柱玻璃截面着色 + 真实气体色 + 电路硬切单管角色 + 雨街水洼 | C / A · Canvas 2D + WebGL2 | 30 fps · 踩拍电路切 | 纯代码 |
| `bm/phosphor-glyph-grid` | [荧光字符终端](screen-and-luminous.md#phosphor-glyph-grid) | 等宽字格拼图 + 单色琥珀荧光屏物理 + 底部状态带 | C · 2D | 24 fps · 一拍一整格跳变 | 纯代码 |
| `bm/subtitle-bar-bulletin` | [字条快讯](screen-and-luminous.md#subtitle-bar-bulletin) | 大字条逐句弹出的快讯画面 | C · 2D | 30 fps · 120 拍每分钟、剪点全落在 | 纯代码 |
| `bm/split-clock-race` | [分屏计时赛](screen-and-luminous.md#split-clock-race) | 左右分屏大数字倒计时对跑 | C · 2D | 30 fps · 画面时间等于事件时间、一秒不 | 纯代码 |
| `bm/black-stage-reveal` | [黑场发布会](screen-and-luminous.md#black-stage-reveal) | 黑底聚光逐项揭晓的产品演示 | C · 2D | 24 fps · 每分钟 120 拍、十六分音 | 纯代码 |
| `bm/cyan-projection-readout` | [青色投影读数](screen-and-luminous.md#cyan-projection-readout) | 半透明青色投影与读数浮层 | C · 2D | 24 fps · 一拍一帧 | 纯代码 |
| `bm/real-ui-recording` | [真机界面实录](screen-and-luminous.md#real-ui-recording) | 真实软件界面操作的录制画面 | C · 2D | 30 fps · 30 fps 一拍一 | 纯代码 |
| `bm/five-second-arcade` | [五秒小游戏](screen-and-luminous.md#five-second-arcade) | 五秒一关的小游戏快速切换 | C · 2D + offscreen-c2d | 24 fps · 三档节拍一路加速（每分钟 1 | 纯代码 |
| `bm/studio-lowerthird-reel` | [演播室字幕条](screen-and-luminous.md#studio-lowerthird-reel) | 电视台标版与滚动字幕条 | C · 2D | 30 fps · 每分钟 120 拍 | 纯代码 |
| `bm/tilemap-dialog-quest` | [十六位冒险](screen-and-luminous.md#tilemap-dialog-quest) | 十六位色块地图与对话框 | C · 2D | 24 fps · 24 fps 出片 | 纯代码 |
| `bm/finger-draw-playboard` | [手绘战术标注](screen-and-luminous.md#finger-draw-playboard) | 在比赛画面上手绘箭头与圈 | C · 2D | 30 fps · 先完整播一遍再拆开：直播、倒 | 纯代码 |
| `bm/dust-cloud-reshape` | [粒云变形](screen-and-luminous.md#dust-cloud-reshape) | 大量小粒子聚成不同形状 | C · 2D | 30 fps · 一拍一连续流动 | 纯代码 |
| `bm/glow-targeting-skyline` | [霓虹瞄准都市](screen-and-luminous.md#glow-targeting-skyline) | 点阵城市上叠霓虹瞄准框 | C · 2D | 30 fps · 每分钟 120 拍、事件全落 | 纯代码 |
| `bm/frosted-gradient-bead` | [磨砂渐变珠](screen-and-luminous.md#frosted-gradient-bead) | 渐变底上半透明磨砂圆珠 | C · 2D | 30 fps · 一拍一全程连续：弹簧落位、正 | 纯代码 |
| `bm/sunset-horizon-grid` | [落日地平线](screen-and-luminous.md#sunset-horizon-grid) | 紫红落日与透视网格地面 | C · 2D | 30 fps · 一拍一一镜到底 | 纯代码 |
| `bm/coarse-tile-sprites` | [粗格像素块](screen-and-luminous.md#coarse-tile-sprites) | 低分辨率色块角色与背景 | C · 2D + offscreen-c2d | 30 fps · 相机按整数逻辑像素滚动 | 纯代码 |
| `bm/tilted-card-dolly` | [倾斜卡片推镜](screen-and-luminous.md#tilted-card-dolly) | 网页截图成卡片并缓慢推近 | C / A · 2D + offscreen-c2d | 30 fps · 30 fps 一拍一弹簧入场 | 纯代码 |

### 2.6 立体微缩、仪器实证与数据地图（23 式）→ [spatial-and-instruments.md](spatial-and-instruments.md)

| 北冥编号 | 风格名 | 核心媒介特征 | 推荐路线与执行面 | 建议帧率 / 节拍 | 素材边界 |
|---|---|---|---|---|---|
| `bm/wax-crayon-diorama` | [蜡笔立体世界](spatial-and-instruments.md#wax-crayon-diorama) | 3D 场景隐式追踪轮廓重绘为静止纸面蜡笔 + 第一人称视线 | A / C · WebGL2 + 2D | 24 fps · 一拍二 12 张/秒 | 纯代码 |
| `bm/dual-energy-xray` | [安检 X 光](spatial-and-instruments.md#dual-energy-xray) | 双面加色路径厚度 + 四材原子序数伪彩 + 扫描幕与 3D CT | A / C · WebGL2（Three.js） | 30 fps · 一拍一 | 纯代码（法规须注源） |
| `bm/radar-sweep-doc` | [雷达扫描纪录片](spatial-and-instruments.md#radar-sweep-doc) | 纯黑未见底 + 解析扫描光面与衰减回波 + 冷边光 + 扫描擦字 | A / C · WebGL2（Three.js） | 24 fps · 脉冲推进 | 纯代码（数据须注源） |
| `bm/radiometric-thermal` | [热成像](spatial-and-instruments.md#radiometric-thermal) | 可见光/温度双通道 + 发射率天空反射 + 传感器降采噪声与铁红标 | A / C · WebGL2（Three.js） | 30 fps · 读数 6 Hz | 纯代码 |
| `bm/relief-data-atlas` | [立体地图解说](spatial-and-instruments.md#relief-data-atlas) | 真实高程 ×3 浮雕 + 烘焙低阳影 + 水深海域 + 辉光数据与地层切面 | A / C · WebGL2（Three.js） | 24 fps · 对数流畅 | 公开高程/CC BY 影像 + 合规地图 |
| `bm/flocked-agent-board` | [小人模拟实验](spatial-and-instruments.md#flocked-agent-board) | 暖纸实验板 + 实例化哑光植绒小偶 + 确定性仿真排入板面直方图 | A / C · WebGL2（Three.js） | 24 fps · 步距跳跃 | 纯代码 |
| `bm/backlit-slide-sheet` | [灯箱底片台](spatial-and-instruments.md#backlit-slide-sheet) | 灯箱上排开底片与档案卡 | C · 2D | 24 fps · 24 fps 一拍一 | 纯代码 |
| `bm/studded-block-stopmotion` | [颗粒积木定格](spatial-and-instruments.md#studded-block-stopmotion) | 带凸点积木搭成的定格场景 | C / A · 2D + WebGL2 | 24 fps · 24 fps 下积木、角色与 | 纯代码 |
| `bm/pinned-spec-panel` | [钉板规格简报](spatial-and-instruments.md#pinned-spec-panel) | 钉满规格卡与尺寸标注的板面 | C · 2D | 24 fps · 24 fps 一拍一 | 纯代码 |
| `bm/tangible-bar-column` | [实物柱模数据](spatial-and-instruments.md#tangible-bar-column) | 数据做成实体柱体摆在桌面 | C / A · 2D + offscreen-c2d | 24 fps · 逐帧 24 fps 一镜到底 | public-data |
| `bm/floating-window-dolly` | [浮窗穿行](spatial-and-instruments.md#floating-window-dolly) | 镜头在悬浮窗口之间穿行 | C · 2D | 30 fps · 一拍一连续一镜到底 | 纯代码 |
| `bm/refractive-bottle-render` | [折射瓶体渲染](spatial-and-instruments.md#refractive-bottle-render) | 透明材质折射高光的产品镜头 | C / A · 2D | 24 fps · 24 fps 一拍一缓动 | 纯代码 |
| `bm/tiltfocus-sprite-stage` | [景深点阵舞台](spatial-and-instruments.md#tiltfocus-sprite-stage) | 平面角色站在有景深的立体场景 | C / A · 2D + WebGL2 | 60 fps · 60 fps 下相机、灯光、 | 纯代码 |
| `bm/scan-dot-terrain` | [扫描点地形](spatial-and-instruments.md#scan-dot-terrain) | 激光扫描点阵堆出的地形 | C · 2D | 24 fps · 一拍一连续一镜到底 | public-data |
| `bm/faceted-islet-turntable` | [棱面小岛转台](spatial-and-instruments.md#faceted-islet-turntable) | 少面数棱面小岛缓慢转动 | C / A · 2D + offscreen-c2d | 24 fps · 逐帧 24 fps 一镜到底 | 纯代码 |
| `bm/petri-dish-closeup` | [培养皿视野](spatial-and-instruments.md#petri-dish-closeup) | 圆形镜头视野里的微观物体 | C · 2D | 24 fps · 一镜对数螺线俯冲、缩放与转动 | 纯代码 |
| `bm/fold-card-stage` | [折叠弹起卡片](spatial-and-instruments.md#fold-card-stage) | 翻页后立起的折叠卡片场景 | C / A · 2D + WebGL2 | 60 fps · 60 fps 一拍一 | 纯代码 |
| `bm/orbital-tile-zoom` | [轨道图块缩放](spatial-and-instruments.md#orbital-tile-zoom) | 卫星影像图块逐级放大讲解 | C · 2D | 24 fps · 轨道远景里括号游移后过冲锁定 | 纯代码 |
| `bm/blur-band-miniature` | [模糊带微缩](spatial-and-instruments.md#blur-band-miniature) | 上下虚化带让实景像小模型 | C / A · 2D + WebGL2 | 24 fps · 24 fps | 纯代码 |
| `bm/plain-volume-projection` | [素体体块投影](spatial-and-instruments.md#plain-volume-projection) | 白色体块上投射光影画面 | C / A · 2D + WebGL2 | 24 fps · 24 fps 逐帧 | 纯代码 |
| `bm/cabinet-angle-blocks` | [斜角积木场景](spatial-and-instruments.md#cabinet-angle-blocks) | 亮色斜角方块堆成的场景 | C / A · 2D | 30 fps · 逐帧 30 fps 一镜到底 | 纯代码 |
| `bm/soft-studio-matte` | [柔光影棚实体](spatial-and-instruments.md#soft-studio-matte) | 柔光影棚里圆润立体模型 | C / D · 2D | 30 fps · 30 fps 连续运动 | 纯代码 |
| `bm/mercury-blob-drift` | [水银流体](spatial-and-instruments.md#mercury-blob-drift) | 镜面金属液滴相融流动 | A / C · 2D + WebGL2 | 30 fps · 一拍一变速仿真时钟（撞击银冠 | 纯代码 |

---

## 3. 北冥工程落点与共性能力盘点

- **立即可用的仓库模块**【仓库实证】：
  - 时间与节拍：`engine/core/clock.js`、`engine/core/tempo.js`、`engine/core/math.js`、`engine/core/noise.js`、`engine/production/timeline.js`
  - 绘图、距离场与字骨：`engine/paint/canvas.js`、`engine/paint/curve.js`、`engine/paint/ink.js`、`engine/paint/affine.js`、`engine/paint/light.js`、`engine/form/sdf.js`、`engine/overlay/skeleton.js`、`engine/overlay/text.js`、`engine/overlay/cjk.js`
  - 后期与离屏渲染：`engine/look/ids.js`、`engine/look/ink.js`、`engine/look/bloom.js`、`engine/look/grade.js`、`engine/offscreen/c2d.mjs`、`engine/render/lib/yuv.mjs`
  - 声音与拟音：`engine/audio/cues.py`、`engine/audio/cuecheck.py`、`engine/audio/director.py`、`engine/audio/foley.py`、`engine/audio/procedural.py`、`engine/audio/ambience.py`、`engine/audio/sampler.py`、`engine/audio/mixing.py`
- **值得优先沉淀为共享 `engine/` 层的共性【待实现】能力**（119 式各分册对应的 `craft-style-*` 技术卡已在 `beiming/cards/` 全部升至 `reproduced`，含 `data` 求值、`comp` 合成/像素滤镜与自测，见 [技术卡目录](../../../../beiming/cards/README.md)；进一步向共享 WebGL2 / 二维着色器基座下沉的共性方向如下）：
  1. 物体空间/参考相机锚定着色器基座（同时服务彩铅科普、1-bit 点阵、流场风线、蜡笔立体世界）；
  2. 纸面/实体套印与密度透射合成器（同时服务视觉笔记、平板速写、马克笔、波普艺术、流水线图解）；
  3. 屏幕像素保底宽与多样本短快门亚像素抗闪烁线稿管线（同时服务线稿剖面、分色机械、雷达扫描、立体地图）。
- **自动化验证**：`node --test tests/style/assimilated-styles.test.mjs` 校验 119 式目录完整、锚点有效、引用的 `engine/` 路径真实存在，以及全目录零上游标识/品牌名/色值常量/本机路径泄露。

---

## 出处与许可

本目录（`routes/directing/craft/styles/`，含本页、六篇分册与 `catalog.json`）中，原有 33 式的风格媒介物理规律与制作方法论来自离线考察外部开源风格体系 `$甲-v2` 后的净室独立撰写，未引入任何上游源码、文档原文、提示词、目录编号、色值常量、角色设定、字体、音效、成片或静帧素材。另外 86 式是对两套第三方风格库固定快照（`$甲`、`$乙`）里同类画风的重写，做法与逐式说明见各分册的「出处与许可」段：其中 3 式走净室流程（读快照的人写画面规格、没见过快照的人凭规格写代码）；其余参考快照里该画风的说明、样图与演示代码改写，属派生实现，风格卡代码文件头写明来源、MIT 许可与上游版权；演示片题材均为北冥自编。完整上游版本、非商用文档许可边界与登记记录见 [SOURCES.md](../../SOURCES.md) 与根目录 [THIRD-PARTY.md](../../../../THIRD-PARTY.md#13-做法参考没有搬代码)。
