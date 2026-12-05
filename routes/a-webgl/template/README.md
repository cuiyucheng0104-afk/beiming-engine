# {{TITLE}}

北冥风格路线 · WebGL 三渲二的作品，由 `routes/a-webgl/template` 复制而来。路线手册：[routes/a-webgl/README.md](../../routes/a-webgl/README.md)（「参考作品」一节逐条写了这个模版示范了哪条工艺）。

出片（在仓库根目录，按顺序；默认自动交付模式 `--final` 不拦 look / animatic 人工前置闸，需要逐步人工审阅时加 `--delivery-mode review`，每道闸停下来请用户看，原话用 `npm run film -- review approve <闸> films/{{NAME}} --quote … --source … --reviewer …` 记）：

1. 字体子集（改了 `film.json` 的 `texts` 就重跑；缺字直接失败）：`node tools/fonts/subset.mjs films/{{NAME}}`
2. 只读检查：`npm run film -- check films/{{NAME}}`
3. 风格关键帧（look 闸）：`npm run film -- stills films/{{NAME}}`；自查构图与剪影再加 `--query guides=1`、`--query sil=1` 各出一组
4. 动态预演（animatic 闸）：`npm run film -- animatic films/{{NAME}}`
5. 终渲（声音 → 逐帧 → 封装 → 网页版 → 机器 QA）：默认自动交付 `npm run film -- build films/{{NAME}} --final`（不拦 look / animatic 人工前置闸，机器 QA 必过）；人工审阅模式加 `--delivery-mode review`（需先过 look 与 animatic 闸）；不加 `--final` 为工作版

改哪里：`film.json`（时长、镜头表、事件、文字、字体、画风预设）→ `world.js`（色指定、材质与皴、主体、水面、太阳）→ `shots/*.js`（每镜的机位、底板、运动）→ `main.js`（片名与副标题的版式和节奏）→ `sound.py`（声音）。`out/` 不提交；`fonts/`、`review/` 随作品提交。

## 声音从哪里来（真实出片 vs CI 离线）

本模版的声音全部程序化合成，不取任何外部采样。作品要取外部音效或音色包时，**唯一入口是 `engine.audio.resolve_sfx`**（`sound.py` 里已备好 `sfx()` 选材落锁、`locked_sfx()` 渲染期读锁两个薄封装；不要自己下载、扫盘或直接读缓存文件）：

- 真实出片：`policy` 默认 `real_first`（`BEIMING_SFX_POLICY` 可设 `gpu_bne_first`），选材结果原子写入 `films/{{NAME}}/audio.lock.json`（sha256 Fail-Closed）；锁随作品提交，出片以锁为准。
- CI / 离线：设 `BEIMING_SFX_OFFLINE=1`，`resolve_sfx` 跳过 `tier2_freesound` 等在线源、**零网络**，回退到本地源或 `tier3_procedural`；离线与在线只差「选材」，不差混音、响度与声画对位。
- 许可只认白名单（`cc0` / `byo-commercial` / `owner-confirmed` / `procedural-generated` / `mit` / `apache-2.0`）；取到 AI 生成或第三方素材按 `docs/rights/aigc.md`、`docs/rights/licensing.md` 做标识与署名。
- 细则见仓库根的 `skills/sound-design/SKILL.md`。
