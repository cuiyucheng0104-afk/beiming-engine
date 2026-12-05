---
name: sound-design
description: 在北冥仓库里做声音设计与音效选材时用它：写或改作品的 sound.py / mix.py、给镜头配环境声与拟音、从外部取音效或音色包、决定音效从哪里来（真实录音 / BNE 音色包 / 程序化合成）、管 audio.lock.json 确定性资产锁，以及区分真实出片与 CI 离线两种取声口径。改 engine/audio/* 的实现本身、纯画面渲染、整部片的选路线与闸门流程不触发本 skill。
---

# 北冥声音设计：取声口径与确定性资产锁

本 skill 只管「声音从哪里来、怎么保证可复现」，不管混音算法本身（那是 `engine/audio/` 的实现，改它先读该目录下的文件头注释）。做整部片先走 `beiming-film`；本 skill 是它在声音那一段的展开。

## 一条硬规则

**作品里任何不是本脚本当场合成的音频，一律经 `engine.audio.resolve_sfx` 取。** 不自己下载、不写死本机路径、不扫盘挑文件、不把外部采样直接 `sf.read` 进混音。`resolve_sfx` 是唯一入口，它同时负责许可校验、sha256 校验与落锁。

```python
from engine.audio.resolve_sfx import resolve_sfx, prepare_audio_lock, resolve_from_lock_only
```

## 两种口径：真实出片 vs CI 离线

| | 真实出片 | CI / 离线 |
|---|---|---|
| 策略 | `policy='real_first'`（默认；`BEIMING_SFX_POLICY` 可设 `gpu_bne_first`） | 同左，策略不变 |
| 网络 | 允许：锁未命中时可走 `tier2_freesound` 等在线源 | **零网络**：设 `BEIMING_SFX_OFFLINE=1`，在线源整级跳过 |
| 选材顺序 | `tier0_lock` → `tier1_byo` → `tier1_bne` → `tier2_freesound` → `tier3_procedural` | `tier0_lock` → `tier1_byo` → `tier1_bne` → `tier3_procedural` |
| 产物 | 选材结果原子写入 `<作品目录>/audio.lock.json` | 同样写锁；离线只是取声范围变窄 |
| 混音与对位 | 不变 | 不变（离线与在线只差「选材」，不差「混音、响度、声画对位」） |

要点：

- **CI offline 是默认值要满足的口径**：`BEIMING_SFX_OFFLINE=1` 时 `resolve_sfx` 一次网络请求都不发，拿不到就平滑回退到本地源或程序化合成，不报错、不挂起。
- 离线跑出来的锁与在线跑出来的锁**可以不同**（同一 `cue_id` 的来源可能不同），所以锁要随作品提交，出片以锁为准；换口径后重跑会按锁命中已有条目，不会悄悄换源。
- 不要为了「离线能过」去改策略或伪造锁条目；`policy` 只允许 `real_first` / `gpu_bne_first`，非法值 Fail-Closed。

## 三个阶段

1. **选材（spotting 之后、渲染之前）**：把全片要取的音效一次备齐，原子写锁。
   ```python
   cues = {'title-bell': {'query': 'bronze bell', 'category': 'metal', 'seed': 31, 'duration_s': 1.2}}
   got = prepare_audio_lock(cues, 'films/<名字>/audio.lock.json')   # {cue_id: ResolvedSfx}
   ```
2. **渲染期取声**：只读锁，零网络、零扫盘、零重合成；缺锁、缺条目或哈希不匹配一律 Fail-Closed。
   ```python
   r = resolve_from_lock_only('films/<名字>/audio.lock.json', 'title-bell')
   # r.path / r.tier / r.source_id / r.license / r.sha256 / r.policy / r.duration_s
   ```
3. **核对**：`npm run audio:qa -- --film films/<名字>`（混音门禁）、`npm run audio:cuecheck -- films/<名字>`（声画拍点）、`node tools/env/py.mjs tools/verify_provenance.py`（溯源与许可白名单，exit 0 才算过）。

## 写作品声音脚本时的约定

- 时间只从 `film.json` 的整数帧事件表来（页面用 `engine/production/timeline.js` 的 `pageTiming`），不在脚本里写秒数。
- 每个音效给稳定的 `cue_id`：改了 `query`/`seed`/`duration_s`/`sr` 等于换了素材，锁会按新键重新选材；只想改摆放时间就只改事件帧。
- `seed` 必须是整数；同一 `cue_id` + 同一参数永远同一段声音（确定性）。
- 许可只认白名单：`cc0` / `byo-commercial` / `owner-confirmed` / `procedural-generated` / `mit` / `apache-2.0`。取到 AI 生成或第三方素材，按 [docs/rights/aigc.md](../../docs/rights/aigc.md) 与 [docs/rights/licensing.md](../../docs/rights/licensing.md) 做标识与署名。
- 缺中国器物干声时可用 `npm run audio:foundry -- gen --prompt <描述>` 按需补库（隔离 venv、≥18 GiB 空闲显存；产物含 AI 生成内容，缓存不入库）。补库仍然经 `resolve_sfx` 进片，不直接引用缓存文件。

## 常见坑

- **绕过锁**：直接读 `audio_cache/` 里的文件 → 哈希与许可都没校验，出片不可复现。
- **锁不进版本库**：`audio.lock.json` 要随作品提交；`out/` 不提交。
- **在 CI 里指望在线源**：没设 `BEIMING_SFX_OFFLINE=1` 时测试可能去够网络；离线测试要显式设它。
- **把秒数写进脚本**：换档位/改切点后声画对不上，`cuecheck` 会报。

## 参考

- 接口与参数：[references/resolve-sfx.md](references/resolve-sfx.md)
- 实现与测试：`engine/audio/resolve_sfx.py`、`tests/audio/test_cold_start_sfx.py`
- 环境变量：[docs/ENVIRONMENT.md](../../docs/ENVIRONMENT.md)（`BEIMING_SFX_POLICY` / `BEIMING_SFX_OFFLINE`）
