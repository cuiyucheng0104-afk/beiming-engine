# {{TITLE}}

北冥光追 · 物理路径追踪（D 路线）作品，由 `routes/d-pathtrace/template` 生成。路线手册：[routes/d-pathtrace/README.md](/routes/d-pathtrace/README.md)。

出片（在仓库根目录按顺序执行；每道闸停下来请用户看，原话用 `npm run film -- review approve <闸> films/{{NAME}} --quote … --source … --reviewer …` 记录）：

1. 只读检查：`npm run film -- check films/{{NAME}}`
2. 风格关键帧（look 闸）：`npm run film -- stills films/{{NAME}}`
3. 动态预演（animatic 闸，半分辨率 4 SPP）：`npm run film -- animatic films/{{NAME}}`
4. 工作版整片 / 终渲：`npm run film -- build films/{{NAME}}`（终渲加 `--final`，须先过前两道闸）

改哪里：`film.json`（时长、整数帧镜头表与事件表、`pathtrace` 采样与 `shotSpp`）→ `scene.ts`（拉丝钨钢几何、WGSL 材质、面光源、机位与 `textsAt` 安全区铭牌）→ `mix.py`（48 kHz 立体声音轨与事件起音自检）→ `TREATMENT.md`（导演阐述）。`out/` 不提交；`review/` 随作品提交。

## 声音从哪里来（真实出片 vs CI 离线）

本模版的声音全部程序化合成，不取任何外部采样。作品要取外部音效或音色包时，**唯一入口是 `engine.audio.resolve_sfx`**（`mix.py` 里已备好 `sfx()` 选材落锁、`locked_sfx()` 渲染期读锁两个薄封装；不要自己下载、扫盘或直接读缓存文件）：

- 真实出片：`policy` 默认 `real_first`（`BEIMING_SFX_POLICY` 可设 `gpu_bne_first`），选材结果原子写入 `films/{{NAME}}/audio.lock.json`（sha256 Fail-Closed）；锁随作品提交，出片以锁为准。
- CI / 离线：设 `BEIMING_SFX_OFFLINE=1`，`resolve_sfx` 跳过 `tier2_freesound` 等在线源、**零网络**，回退到本地源或 `tier3_procedural`；离线与在线只差「选材」，不差混音、响度与声画对位。
- 许可只认白名单（`cc0` / `byo-commercial` / `owner-confirmed` / `procedural-generated` / `mit` / `apache-2.0`）；取到 AI 生成或第三方素材按 `docs/rights/aigc.md`、`docs/rights/licensing.md` 做标识与署名。
- 细则见仓库根的 `skills/sound-design/SKILL.md`。
