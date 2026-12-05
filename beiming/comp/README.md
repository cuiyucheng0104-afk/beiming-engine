# 合成收尾

接收[帧源](../kernel/contracts/source/CONTRACT.md)与[输出通道](../kernel/contracts/passes/CONTRACT.md)，按[片子描述](../kernel/contracts/film/CONTRACT.md)交付成片。公共入口在 `index.mjs`；跨组件交接遵循[目录归属契约](../kernel/contracts/ownership/CONTRACT.md)。

## 混用镜头

`frames[shotId].overlay` 接收 `{ pattern, start?, kind?: 'png', opacity? }`（`%0Nd` 直通 RGBA PNG 逐帧配对，`start` 默认 0，`opacity` 默认 1，范围 `(0, 1]`），在 AgX/sRGB 显示变换后、收尾与 BT.709 转换前叠加。

```js
const overlay = await renderAnchoredOverlayFrames({ meta, params, outDir: overlayDir })
await composeMixedFilm({ ...deliverOpts, overlayShot: 's01', overlay })
```

`meta` 按局部帧号排且与底图同尺寸；`params.callouts` 指定实体、可选锚点、文字及偏移；换机位只换新帧与 `meta`。传 `pageSource` 用 three 宿主渲染 `x7-overlay.shot.js`，省略则由 `overlay.anchored` 离屏绘制。`overlayDir` 为新目录（父目录需存在）；交付启用 `web`/`contact`，切点取自镜头表，`run.json` 记录叠加输入路径。

## 显示变换：AgX 查找表

AgX 算子链、65³ 查找表、签锁与第 6 级读数见 [lut/README.md](lut/README.md)。

## 流式输出

`encode(opts)`、`deliver(opts)` 默认同步；传 `sinkFactory` 后返回 Promise（参数错即拒绝），如 `await deliver({ ...opts, sinkFactory: openEncoderSink })`。

每路输出调一次 `sinkFactory({ path, preset, args, timeoutMs, expectedFrames })`，返回 `{ write, finish, abort }`（或其 Promise）。各端收到相同 yuv420p 字节，全部 `write` 完成才读下一块；`args` 从 `pipe:0` 读入且不含输出文件名。

- `openFileSink({ path })`（别名 `openSink`）：原样保存裸 YUV。
- `openEncoderSink(spec)`（别名 `startEncoderSink`）：送入 FFmpeg；`timeoutMs` 含等待 drain。`finish()` 确认非空、退出码 0、收到 `-progress pipe:1` 完成回报且帧数匹配后，由同目录临时文件原子发布。
- `await sink.abort()` 可重入，清理未发布文件且不覆写已有成品。多路 `encode` 不回滚已发布端；整包原子发布用 `deliver`。宿主被强杀时确认进程退出再清 `.beiming-*`。

## 事件拟音

`events/0.1` 可选 `foley.impact`、`foley.step`、`foley.metal`、`foley.cloth`（如 `{ "id": "step1", "kind": "named", "from": "film", "frame": 24, "sub": 0.5, "audio": "foley.step", "sync": "pcenter" }`）。

`mixEvents(events, { seed })` 输出 48 kHz 立体声，按 `frame + sub` 对齐 `onset` 或 `pcenter`；每材质轮换四变体，`deliver` 用锁定全片种子逐位重放。非静音母带按 320k/192k 试编 AAC，峰值超标或响度偏离 >0.9 LU 时从原混音重限幅补偿，发布前复量成片。复测运行 `node --test --test-name-pattern=X5-R4-Red beiming/comp/x5.test.mjs`（`X5_FULL_MATRIX=1` 展开全矩阵）。

## Python 程序化声音脚本

`runAudioScript({ script, events, outPath, workDir, args, python, cwd, env, timeoutMs, expectedFrames, fps })` 不经 shell 调用事件驱动 `.py` 声音脚本：

- `resolvePython(explicitPython?)` 接受可选非空字符串或 `{ python?, env? }`（`env` 叠加到 `process.env`）。先查显式 `python`，再查 `BEIMING_PYTHON` → `BEIMING_PY` → `PYTHON`：两档仅校验可执行、不查 `numpy`，不可用直报 `env.python-missing`。未指定时按仓库 `.venv`（含 worktree 主仓）→ `/opt/homebrew/bin/python3.14` → `/opt/homebrew/bin/python3` → `python3` → `python`（Windows 追加 `py -3.12` → `py -3`）两轮探测：先找含 `numpy`，无则降级。
- 默认声源路由接线（`sfxRoutingEnv`）：子进程默认 `BEIMING_SFX_POLICY=real_first`（非法值 Fail-Closed 报 `usage.bad-argument`），透传 `BEIMING_SFX_OFFLINE` 与 `BEIMING_AUDIO_LOCK`；离线时删掉子进程的 `FREESOUND_TOKEN`，comp 不传在线 fetcher。声音脚本里的离散音效照此经 `engine/audio/resolve_sfx.py` 选材并写 `audio.lock.json`。
- 传入 `--events <events.json> --out <out.wav>` 与附加 `args`，设 `BEIMING_EVENTS`、`BEIMING_AUDIO_OUT` 及有值时的 `BEIMING_FRAMES`、`BEIMING_FPS`；`events` 可传 JSON 路径或纯对象，未传 `cwd` 时以暂存目录为工作目录。
- 校验退出码 0、48 kHz 单/双声道有限样本 WAV 且对齐 `expectedFrames`；从暂存目录收集伴随文件并事务性落盘至 `outDir = dirname(outPath)`：`report.json` → `<outDir>/report.json`，分轨 `stems/*.wav` → `<outDir>/stems/<outBase>/*.wav`（`outBase` 为输出 WAV 去后缀名，省 `outPath` 时为 `script-audio`）。
- `deliver({ ...opts, audioScript: { script, events?, args?, python?, cwd?, env?, at?, gainDb?, mastered?, timeoutMs? } })` 透传 `cwd`/`env`，将脚本作首阶段写入 `run.json` 的 `audio-script`（路径脱敏 `<script>`、`<events>`、`<out>`、`<work>`、`<arg-path:i>`，分隔符统一 `/`）。`mastered: true` 跳过二次 `masterAudio` 限幅（拒全零与响度/峰值越界）并复核成片 `measureLoudness` 与 `measureAac`。
