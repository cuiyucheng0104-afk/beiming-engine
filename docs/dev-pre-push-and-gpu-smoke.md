# 推送前 3 秒硬包与真 GPU 30 秒冒烟

> 读者：提交改动并推送的开发者与 agent｜状态：工程规范｜适用范围：本仓库全部分支

轨道策略只有一份：`.orca/track-policy.json`（统一派单器读它）。它把改动按 **Blast Radius** 分成三档——Track 1 小改动（≤5 个文件、≤250 行、≤3 个新 import，不做多候选扇出）、Track 2 只读 / 测试扇出（≤3 个候选、只展开一层）、Track 3 疑难（≤3 个候选、48 小时封顶）。命中红线正则或语义触发器的改动不按 Track 1 走。

## 1. 推送前：3 秒硬包（Fail-Closed）

推送前跑 `npm run check:pre-push`。五条检查并行跑，任一条不过、或总耗时超过 3000ms，都以非 0 退出，不做「大概是」的兜底：

| # | 检查 | 命令 | 分母怎么读 |
|---|---|---|---|
| 1 | 架构守卫 | `node beiming/kernel/guard.mjs` | 末行「扫描 N 个文件，发现 M 个问题」，M 必须是 0 |
| 2 | CI 分流单测 | `node --test tests/ci/ci-plan.test.mjs tests/ci/shards.test.mjs` | `pass / fail / skipped`，fail 与 skipped 必须是 0 |
| 3 | 合规扫描 | `node tools/compliance/scan.mjs --staged` | 末行结论，阻断 0、提示 0 |
| 4 | 静态检查 | 对暂存的 `.mjs` 跑 `eslint`（没有暂存 `.mjs` 或找不到 eslint 时跳过） | 退出码 0 |
| 5 | 轨道策略 | `validateTrackPolicy()` | 0 条错误；策略文件合法且 `.orca/bot-tools.json` 不存在 |

`tools/pre-push-check.mjs` 是纯 Node、零第三方依赖，不 `import` `beiming/` 里的任何模块。

## 2. 推送后：触发独立审阅

推送并开 PR 之后，第一条评论发 `@codex review`。审阅方是 **Anti-Groupthink Judge**：只看策略里 `blind_judge_envelope` 允许的四项硬证据（命令退出码、测试计数、diff 统计、日志摘录），不看作者自评与叙述。

## 3. 远程编译之后的真卡 30 秒冒烟

远程编译通过不等于目标显卡上能跑：着色器绑定表（SBT）与扩展越界只在目标卡的运行时暴露。改动涉及着色器或 GPU 后端时，远程编译出二进制后必须送到目标真 GPU 主机上跑 30 秒二进制冒烟，NVIDIA 驱动、Metal、RADV 三类后端各自至少覆盖一台；冒烟用 `flock` 独占锁串行化，同一台机器同一时刻只有一个冒烟进程：

```sh
flock -w 600 .cache/gpu-smoke.lock <30 秒冒烟命令>
```

冒烟命令本身由各后端的运维脚本提供，本页不写主机名、地址与凭据（Clean-Room）。
