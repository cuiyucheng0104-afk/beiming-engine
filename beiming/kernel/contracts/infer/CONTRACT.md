# 异步推理（infer）

版本：0.1.0

## 1. 范围

管：

- 异步推理作业 `infer-job/0.1` 的结构与语义不变量：任务种类、模型标识与摘要、确定性档位、种子、参数、输入引用与预算。
- 推理内容锁 `infer-lock/0.1`：一次推理物化下来的结果登记（请求键、执行器、输出引用、用量与时刻）。
- 推理输入的产物引用 `ArtifactRef` 里 `file://` 形式的限制（UNC 主机段、路径穿越）。
- 请求键（`requestKey`）的派生口径与规范化 JSON 的写法。

不管：

- 适配器怎么和具体后端说话（OpenAI 兼容端点、异步作业端点）、缓存目录怎么落盘：见 `beiming/infer/README.md`。
- 用量怎么入账：账本行 `job-ledger/0.2` 的 `poolUsage` 由 `beiming/jobs/ledger.mjs` 管。
- 错误码的退出码与前缀：错误码表契约（ER）。

## 2. 术语

| 词 | 含义 |
|---|---|
| 推理作业 | 交给外部推理后端的一次任务：生成、增强或问答。 |
| 内容锁 | 一次推理物化下来的结果登记：哪些输出、摘要多少、花了多少。推理不保证逐位一致，再次执行同一作业时由锁决定认不认新产出。 |
| 请求键 | `requestKey`，由作业的语义字段派生的 `sha256:` 摘要；同键即同请求。 |
| 确定性档位 | `determinism`：`hash-same-machine` 表示同一台机器重跑逐位相同；`tolerance` 表示允许漂移。 |
| 执行器 | `executor`：哪个适配器、哪类加速器、哪个驱动指纹执行的。 |
| ArtifactRef | 产物的逻辑引用：`cas://sha256/<64hex>` 或本地 `file://`，带字节数，可附 `mime`。 |

## 3. 结构

推理作业与内容锁的任何一层不得出现本节与结构定义未列出的键（顶层允许 `ext`）。

### 3.1 推理作业 `infer-job/0.1`

| 字段 | 类型 | 必填 | 值域 | 说明 |
|---|---|---|---|---|
| `format` | 字符串 | 是 | `infer-job/0.1` | 格式标识 |
| `idempotencyKey` | 字符串 | 否 | `sha256:` + 64 位小写十六进制 | 幂等键；出现时必须等于按 5.1 派生的请求键（IJ2） |
| `task` | 字符串 | 是 | `image-gen`、`video-gen`、`audio-tts`、`audio-sfx`、`denoise`、`upscale`、`vlm-qa`、`llm-plan` | 任务种类 |
| `model` | 对象 | 是 | 见 3.2 | 模型标识与摘要 |
| `determinism` | 字符串 | 是 | `hash-same-machine`、`tolerance` | 确定性档位 |
| `seed` | 整数 | 否 | `0` 到 `2^53 - 1` | 不出现表示这次不指定种子 |
| `params` | 对象 | 是 | 任意 JSON 对象 | 任务参数；键由适配器按任务解释 |
| `inputs` | 数组 | 否 | 每项见 3.3 | 不出现表示无输入 |
| `budget` | 对象 | 是 | 见 3.4 | 墙钟与用量预算 |
| `ext` | 对象 | 否 | 键带点分前缀 | 私有扩展 |

### 3.2 `model`

| 字段 | 类型 | 必填 | 值域 | 说明 |
|---|---|---|---|---|
| `id` | 字符串 | 是 | 非空，字母、数字与 `._:/@-` | 后端识别的模型名 |
| `digest` | 字符串 | 是 | `sha256:` + 64 位小写十六进制 | 模型权重的摘要，或后端声明的版本摘要 |

### 3.3 `inputs[]` 与 `ArtifactRef`

每项必填 `role`（非空，小写字母开头的小写字母/数字/连字符）与 `ref`；同一作业内 `role` 不得重复（IJ3）。

`ArtifactRef` 必填 `uri`（`cas://sha256/<64hex>` 或 `file://...`）与 `bytes`（非负整数），可选 `mime`（非空）。

### 3.4 `budget`

| 字段 | 类型 | 必填 | 值域 | 说明 |
|---|---|---|---|---|
| `maxWallMs` | 整数 | 是 | `1` 到 `2^53 - 1` | 墙钟预算（毫秒），含轮询 |
| `maxCostUnits` | 数 | 否 | 有限数 `>= 0` | 用量上限，单位同执行器回报的 `usage.unit` |

### 3.5 内容锁 `infer-lock/0.1`

| 字段 | 类型 | 必填 | 值域 | 说明 |
|---|---|---|---|---|
| `format` | 字符串 | 是 | `infer-lock/0.1` | 格式标识 |
| `requestKey` | 字符串 | 是 | `sha256:` + 64 位小写十六进制 | 对应作业按 5.1 派生的请求键 |
| `modelId` | 字符串 | 是 | 同 `model.id` | 实际执行的模型名 |
| `modelDigest` | 字符串 | 是 | `sha256:` + 64 位小写十六进制 | 实际执行的模型摘要 |
| `weightsSha256` | 字符串 | 否 | `sha256:` + 64 位小写十六进制 | 实际加载的权重摘要；执行器不知道时不出现 |
| `seed` | 整数 | 否 | `0` 到 `2^53 - 1` | 实际使用的种子 |
| `executor` | 对象 | 是 | 见 3.6 | 执行器 |
| `outputs` | 数组 | 是 | 至少 1 项，每项见 3.7 | 物化的输出 |
| `usage` | 对象 | 是 | 见 3.8 | 用量 |
| `createdAt` | 字符串 | 是 | ISO-8601 UTC 时刻 | 签发时刻（IL3） |
| `ext` | 对象 | 否 | 键带点分前缀 | 私有扩展 |

### 3.6 `executor`

| 字段 | 类型 | 必填 | 值域 | 说明 |
|---|---|---|---|---|
| `adapter` | 字符串 | 是 | 非空 | 适配器标识，如 `openai`、`async-media` |
| `accelClass` | 字符串 | 是 | 非空 | 加速器类别，如 `remote-openai`、`remote-async` |
| `driverFingerprint` | 字符串 | 是 | 非空 | 驱动或运行时指纹 |

### 3.7 `outputs[]`

每项必填 `role`（非空）与 `ref`；`role` 不得重复（IL1）。这里的 `ref.uri` 只收 `cas://sha256/<64hex>`：锁登记的是物化后的内容，不是本地路径。

### 3.8 `usage`

| 字段 | 类型 | 必填 | 值域 | 说明 |
|---|---|---|---|---|
| `wallMs` | 数 | 是 | 有限数 `>= 0` | 物化墙钟（毫秒） |
| `unit` | 字符串 | 是 | `gpu-sec`、`npu-sec`、`vpu-sec`、`encode-sec`、`image`、`audio-sec`、`video-sec`、`token` | 用量单位，与账本 `poolUsage.unit` 同一张表 |
| `quantity` | 数 | 是 | 有限数 `>= 0` | 用量数 |
| `cacheHit` | 布尔值 | 是 | | 这份产出是否未经外部后端得到（命中既有内容锁）；不是后端自己的前缀缓存。为 `true` 时 `wallMs` 与 `quantity` 必须都是 `0`（IL2） |

## 4. 不变量

| 编号 | 条文 | 怎么查 | 反例文件 |
|---|---|---|---|
| IJ1 | `inputs[].ref.uri` 是 `file://` 时不得带主机段（`localhost` 除外），路径任何一段不得是 `.` 或 `..`，解码后也不得含斜杠、反斜杠或空字节。 | 按 5.3 解析原始串，看主机段与逐段解码后的路径 | `IJ1-unc-host.json`、`IJ1-dotdot-segment.json`、`IJ1-encoded-backslash.json`、`IJ1-encoded-slash.json` |
| IJ2 | `idempotencyKey` 出现时必须等于按 5.1 派生的请求键。 | 对 `{ task, model, determinism, seed, params, inputs }` 按 5.2 规范化后算 sha256，与字段逐字符比 | `IJ2-key-mismatch.json` |
| IJ3 | `inputs` 里不得有两项 `role` 相同。 | 逐字符比 | `IJ3-duplicate-role.json` |
| IL1 | `outputs` 里不得有两项 `role` 相同。 | 逐字符比 | `IL1-duplicate-role.json` |
| IL2 | `usage.cacheHit` 为 `true` 时，`usage.wallMs` 与 `usage.quantity` 必须都是 `0`。 | 看三个数 | `IL2-cache-hit-with-usage.json` |
| IL3 | `createdAt` 必须是真实存在的 UTC 时刻。 | 按 5.4：`Date.parse` 不是 `NaN`，且去掉毫秒段后与 `toISOString()` 逐字符相同 | `IL3-impossible-date.json` |

## 5. 口径

- **5.1 请求键**：`requestKey = 'sha256:' + sha256(canonical({ task, model, determinism, seed, params, inputs }))`。`seed` 不出现按 `null`，`inputs` 不出现按 `[]`；`inputs` 保持原顺序；`model` 原样（含 `id` 与 `digest`）。`idempotencyKey`、`budget`、`ext` 不参与：它们约束这一次调用，不定义请求内容。
- **5.2 规范化 JSON**：无空白；对象键按 UTF-16 码元序升序；数组保持原顺序；数按 `JSON.stringify` 的写法，`-0` 写 `-0`；不允许 `NaN`、无穷、`undefined`、循环引用与非普通对象（遇到即拒，不算弱）。
- **5.3 `file://` 引用**：`uri` 以 `file://` 开头，其后到第一个 `/` 之前是主机段（空串或 `localhost`）；主机段之后的路径按 `/` 切段、逐段 `decodeURIComponent`（解不开即拒），每段不得是 `.` 或 `..`，也不得含斜杠（`/`，如 `%2F`）、反斜杠或空字节。
- **5.4 时刻**：`createdAt` 只收 UTC `Z` 写法，毫秒段可省略或 1 到 3 位。判定：`Date.parse` 不是 `NaN`，且把原串与 `new Date(值).toISOString()` 的毫秒段都去掉后逐字符相同。

## 6. 待定

- `budget.maxCostUnits` 本版只校验结构，不做准入判断：等各后端的计费口径。
- `weightsSha256`：托管后端不暴露权重摘要，只有本地执行器能填。
- 多份同类输入（如多张参考图）暂用不同 `role` 区分（如 `reference-1`、`reference-2`）。

## 7. 变更记录

- `0.1.0`：初版，定义 `infer-job/0.1`、`infer-lock/0.1`、请求键派生与 `file://` 引用限制。
