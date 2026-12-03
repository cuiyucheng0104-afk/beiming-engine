# 异步推理

把生成、增强与问答类任务交给外部推理后端，并以[推理契约](../kernel/contracts/infer/CONTRACT.md)（`infer-job/0.1`、`infer-lock/0.1`）管住请求内容、产出与用量。公共入口在 `index.mjs`；用量经[作业账本](../jobs/ledger.mjs)的 `poolUsage`（`job-ledger/0.2`）入账。

## 用法

```js
const cas = openInferCas(casDir)
const client = createInferClient({ cas, adapters: [
  createOpenAiAdapter({ baseUrl: 'http://<主机>:<端口>', apiKey }),
  createAsyncMediaAdapter({ baseUrl: 'http://<主机>:<端口>', apiKey }),
] })
const { lock, outputs, cacheHit, poolUsage } = await client.run(job, { signal })
```

- `run(job, { lock?, strictLock = true, adapter?, signal? })`：先按 `computeInferKey` 算请求键；有锁且登记的输出都在 CAS、摘要与字节数都对时直接命中（零外部请求，用量记 0）。否则执行适配器，把产出物化进 CAS，与参考锁核对（`strictLock` 时不符抛 `contract.infer-digest-mismatch`），签发并落新锁。
- `outputs` 是 `[{ role, ref: { uri: 'cas://sha256/…', bytes, mime? }, bytes }]`；`poolUsage` 是 `job-ledger/0.2` 的条目，池固定 `infer`。
- 换端点只改 `baseUrl`，引擎代码不动；端点地址来自调用方配置，本组件不读环境变量。
- 含 `file://` 输入的作业按包含文件指纹的 `storageKey` 落锁，外部显式传入 `lock` 仅校验 `requestKey`/`modelId`/`modelDigest`/`seed`（不重算本地 `file://` 内容指纹）。
- `file://` 输入读取以 `lstatSync` 拒绝末级符号链接（父目录路径按宿主文件系统解析）。

## 模块

- `protocol.mjs`：作业与内容锁的严格校验（结构加 IJ1 到 IJ3、IL1 到 IL3）、`computeInferKey`（复用 `beiming/jobs/cache.mjs` 的 `canonicalJson`）、`verifyInferLock`。
- `cache.mjs`：`openInferCas(casDir)`。字节在 `<casDir>/sha256/<ab>/<hex>`，锁在 `<casDir>/locks/<ab>/<hex>.json`；写入走临时文件加 rename，目标必须落在根目录内且目录链上无符号链接。坏锁按未命中，下次成功后重写。
- `adapters/openai.mjs`：`llm-plan`、`vlm-qa` 走 `/v1/chat/completions`（消息里的 `{ type: 'input_ref', role }` 部件换成 data URL 图片，用量取 `usage.total_tokens`），`audio-tts` 走 `/v1/audio/speech`（只收 `wav`，时长按 WAV 头量）。
- `adapters/async-media.mjs`：`image-gen`、`video-gen`、`audio-sfx`、`denoise`、`upscale`，三段式 `POST /v1/infer/jobs` → `GET /v1/infer/jobs/:id` → `POST /v1/infer/jobs/:id/cancel`。提交即 `succeeded` 的走内联快路；产出内联 `data`（base64）或 `url`（相对 baseUrl 或绝对 http(s)）。
- `transport.mjs`：`withBudget` 用 `budget.maxWallMs` 与调用方 `signal` 合成中止信号，响应体按 `maxResponseBytes` 限长读入。

## 错误码

| 码 | 何时 |
|---|---|
| `contract.bad-value`、`contract.unknown-key` | 作业或锁不合契约、适配器产出不合规 |
| `contract.infer-digest-mismatch` | 严格模式下产出与参考锁对不上 |
| `env.infer-backend-unreachable` | 连不上、非 2xx、响应超限、响应不合协议 |
| `failure.infer-backend` | 异步端点把作业判为 `failed` 或 `canceled` |
| `timeout.budget` | 墙钟预算先到（已提交的异步作业会先发 cancel） |
| `env.missing-tool` | 没有适配器认领这项任务 |

调用方中止抛 `AbortError`（`code` 为 `infer.canceled`，控制流约定，不登记）。

## 验证

`node --test beiming/infer/*.test.mjs`（本地 `node:http` 模拟端点，不连外网）；契约正反例：`node beiming/kernel/contracts/validate.mjs infer`。
