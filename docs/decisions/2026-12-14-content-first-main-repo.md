# 2026-12-14 · 主仓只留内容与出片工具

读者｜维护者与全部 agent　状态｜生效（2026-12-14）　依据｜负责人 2026-12-14 的决定；取代 [D21](2026-12-07-b-route-own-runtime.md) 中「B 路线保留在主仓内」的条款，[D14](2026-11-23-core-source-boundary.md) 与 [D16–D20](2026-12-03-architecture-and-boundaries.md) 里讲新内核在本仓库怎么放的条款随代码移出，只作历史记录

| 编号 | 事项 | 决定 | 来源 |
|---|---|---|---|
| D22 | 本仓库的范围 | 本仓库只留**内容**和**把内容出成片的工具**；旧平台、技术卡、B 路线的实现和程序化建模内核移到引擎所在的仓库 `zz8011/beiming-engine` | 负责人 2026-12-14 |

## 1. 留下什么

- **内容**：风格（两套第三方风格库快照 86 式与自研 33 式）、内容卡 168 张（`beiming/cards/`）、导演与各路线的手册、四条路线的模版、案例、影片，统一登记在 [content/catalog.json](../../content/catalog.json)。
- **出片工具**：画面引擎 `engine/`、出片编排与质检 `tools/`、声音栈、作品站。A、C、D 三条路线可以在本仓库出片，仓库里的影片都能重录。
- **B 路线只留手册与模版**（`routes/b-native/`）。`npm run new -- b` 和对 B 作品的 `npm run film` 以退出码 3 结束，并指向 [routes/routes.json](../../routes/routes.json) 里 B 路线的 `runsElsewhere` 登记的仓库。

## 2. 移走什么

- 旧平台：`beiming/` 下除 `cards/` 和内容卡要用的卡文件契约（`beiming/kernel/`）之外的全部目录，连同 72 张技术卡、制片接口和它的 MCP 入口。
- B 路线的实现：`packages/raea/`、`engine/native/`、`engine/render/native.mjs`、`examples/raea/`、`docs/raea/`，以及运行时锁文件。
- 程序化建模内核 `packages/forma/` 和它的 MCP 入口。
- 只为上面这些服务的检查：5090 对拍工作流、夜间重建、架构守卫、阈值与回归集一步。

## 3. 跟着变的规矩

1. **许可记录随代码走**：本仓库的第三方许可只登记仓库里实际有的东西，清单见 [THIRD-PARTY.md](../../THIRD-PARTY.md) 的「许可清单一览」；移走部分的许可记录在引擎所在的仓库维护。两套风格库的快照留在 `cases/vendor/`，许可与署名原样保留。
2. **D15（Blender 版本锁）照旧生效**，用于 `tools/dcc` 的无头烘焙与环境体检。
3. **旧文档里的说法**：其他决定书、工作计划归档和更新日志里提到移走对象的地方是历史记录，不改写；与本页冲突时以本页为准。
