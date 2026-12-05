# resolve_sfx 接口速查

实现：`engine/audio/resolve_sfx.py`（以北冥仓库当前实现为准；文件头注释比本文档准）。

## 三个入口

| 函数 | 用途 | 网络 | 写锁 |
|---|---|---|---|
| `resolve_sfx(query, *, cue_id=None, category=None, policy=None, lock_path=None, lock=None, cache_dir=None, sfx_config=None, bne_bank_dir=None, bne_license=None, freesound_fetcher=None, judge_fn=None, offline=None, seed=0, duration_s=0.6, sr=48000)` | 单个音效选材并落锁 | 取决于 `offline` 与 `BEIMING_SFX_OFFLINE` | 有 `lock_path` 时原子写 |
| `prepare_audio_lock(cues, lock_path, **kwargs)` | 渲染前批量选材 | 同上 | 原子写 |
| `resolve_from_lock_only(lock_path, cue_id, cache_dir=None)` | 渲染期严格读锁 | 零网络、零扫盘、零重合成 | 只读 |

返回值 `ResolvedSfx`（frozen dataclass）：`path` / `tier` / `source_id` / `license` / `sha256` / `policy` / `cache_hit` / `duration_s` / `meta`。

## 分层（tier）

| tier | 来源 | 离线可用 |
|---|---|---|
| `tier0_lock` | `audio.lock.json` 已有条目（sha256 校验通过） | 是 |
| `tier1_byo` | 自带音效库（`sfx_config` 声明的根目录） | 是（本机有库才行） |
| `tier1_bne` | `.bne` 音色包（`gpu_bne_first` 时优先；许可取 manifest） | 是（本机有包才行） |
| `tier2_freesound` | 在线拉取 | **否**，`BEIMING_SFX_OFFLINE=1` 或 `offline=True` 时整级跳过 |
| `tier3_procedural` | 程序化合成（`procedural-generated`） | 是 |

策略 `policy`：`real_first`（默认）或 `gpu_bne_first`；其他值 Fail-Closed。环境变量 `BEIMING_SFX_POLICY` / `BEIMING_SFX_OFFLINE`。

## 锁（beiming.audio-lock/1）

```json
{
  "schema": "beiming.audio-lock/1",
  "policy": "real_first",
  "entries": {
    "title-bell": {
      "cache_path": "tier3_procedural/modal_impact_31.wav",
      "sha256": "<64 位小写十六进制>",
      "tier": "tier3_procedural",
      "source_id": "proc:modal_impact:seed=31",
      "license": "procedural-generated",
      "policy": "real_first",
      "duration_s": 1.2,
      "meta": { "generator": "modal_impact", "seed": 31, "sr": 48000 }
    }
  }
}
```

- 条目键 `cue_id`；`cache_path` 必须是相对路径，禁 `..`、绝对路径与盘符。
- 许可白名单：`cc0` / `byo-commercial` / `owner-confirmed` / `procedural-generated` / `mit` / `apache-2.0`。
- 读锁时逐条 `verify_entry`：文件缺失、为空或 sha256 不匹配一律 `AudioLockError`（Fail-Closed）。
- 锁内不写本机绝对路径、内网地址与凭据；`meta` 只保留白名单键。

## 参数约束

- `query` 非空字符串；`seed` 整数（`bool` 拒绝）；`sr` 正整数；`duration_s` 正有限数。
- `cue_id` 含敏感文本时会被哈希成 `cue_<16hex>`。
- 同一 `(cue_id 或 query, category, seed, duration_s, sr)` 决定锁键；改任一项即换素材。
