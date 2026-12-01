# 2026-11-30 · Blender 主版本与二进制哈希锁定（U9 草案）

读者｜维护者与全部 agent　状态｜草案 / 待 `win32-x64` 真机哈希实采　依据｜[基线决策页](2026-11-10-industrial-baseline.md)（D09、D10）与本仓实机盘点（2026-11-30）

| 编号 | 事项 | 决定 | 来源 |
|---|---|---|---|
| D15 | Blender 主版本与二进制哈希锁（帧源 / 标准答案机 / 资产工具） | 三种角色（Blender 帧源 `beiming/sources/blender/`、核心对拍标准答案机、资产与场景包工具）统一锁定 **Blender 5.2.3 LTS**，在 [`tools/env/spec.json`](../../tools/env/spec.json) 的 `blender` 段登记锁定版本号、按平台-架构（`darwin-arm64`、`linux-x64`、`win32-x64`）的主可执行文件 SHA-256 与跨平台安装修复提示，由 `tools/env/doctor.mjs` 的 `blender.runtime` 项只读核对。未安装 Blender 且未设 `BEIMING_BLENDER` 的环境（包括 GitHub Actions CI）仅报 `info`、退出码仍为 0；显式设置 `BEIMING_BLENDER` 但路径失效或无法执行时判失败。4.5.x 历史参考版本统一登记为 **4.5.16**（见下面第 3 条）。在各平台真机实采哈希之前，本条目保持草案状态。 | 待用户确认（2026-11-30 草案） |

## 当前双机与历史构建档漂移盘点

1. **主力开发机（macOS arm64）**：已于 2026-12-01 从 5.2.0 LTS 升级到 **Blender 5.2.3 LTS**（官方 `blender-5.2.3-macos-arm64.dmg`，摘要与官方 `blender-5.2.3.sha256` 一致；旧版改名保留为 `/Applications/Blender 5.2.0.app`）。主可执行文件 SHA-256 `de1e0455…b619` 由 `node tools/env/doctor.mjs --quick --json` 在本机实采，并已回填 `tools/env/spec.json`。[`beiming/sources/core/chassis/oidn-lock.json`](../../beiming/sources/core/chassis/oidn-lock.json) 的 `darwin-arm64` 段同步换成 5.2.3 自带的 OIDN 2.5.0 与 TBB 动态库：七个库与 5.2.0 的大小逐一相同，内容只差文件末尾的代码签名（`libOpenImageDenoise_core.dylib` 只有末尾 1391 个字节不同），OIDN 版本仍是 2.5.0；四组降噪对拍已在 5.2.3 上重跑（记录在 `beiming/sources/core/chassis/oidn-parity/darwin-arm64-*.json`）。
2. **Linux RTX 5090 标准答案机（linux-x64）**：已运行 **Blender 5.2.3 LTS**，核心内核移植与第 2 级白炉/成像对拍均以 Cycles（Blender 5.2.3）为参考；`oidn-lock.json` 的 `linux-x64` 段已对应该版本自带的 OIDN 2.5.0 动态库，Blender 主可执行文件的 SHA-256 已于 2026-12-01 实采并回填 `tools/env/spec.json`：`b8b07a19…3431`（174,261,472 字节）。核对过程：从官方地址下载 `blender-5.2.3-linux-x64.tar.xz`，压缩包摘要与官方 `blender-5.2.3.sha256` 一致（`78486c01…8eec`）；解压后的可执行文件摘要、以及排除 `__pycache__` 的安装目录摘要（`67dc35f0…b823`，5671 项），与 5090 上在用的那份安装逐位相同。也就是说 5090 上那份来源不明的安装就是官方发行包原样。
3. **4.5.x 历史参考版本（已定：4.5.16）**：`spec.json` 的 `blender.legacyReference` 统一登记为 **Blender 4.5.16**。它是 RTX 5090 上实际装着的那一版，OIDN 2.3.3 构建档（`oidn-lock.json` 的 `oidn23` 段）链接的就是它自带的 OIDN 2.3.3，能实采哈希并复跑（macOS 侧未安装 Blender 4.5）。01 重制片当时出片用的是 `4.5.11`，这只作为历史事实保留；现在没有任何机器装着 4.5.11，无法核对，所以不再作为要对齐或要装的版本。两者同属 4.5 长期支持分支的修补版本。

## 核对规则与非阻断边界

- **解析顺序**：显式设置 `BEIMING_BLENDER` 时只核对它（不回退到默认路径或 `PATH`）；未设时在 macOS 上优先检查 `/Applications/Blender.app/Contents/MacOS/Blender`，再查 `PATH` 中的 `blender`，Linux / Windows 直接查 `PATH` 中的 `blender`（完整变量表见 [docs/ENVIRONMENT.md](../ENVIRONMENT.md)）。
- **判定语义**：
  1. 版本精确等于 `5.2.3` 且 `knownBinaries[platform-arch].sha256` 非空并匹配实算摘要 → `pass`（`verified: true`）。
  2. 版本精确等于 `5.2.3` 但该平台 `sha256` 为 `null` 或缺省（`status: pending-capture`）→ `warn`（`verified: false`，绝不静默标绿）。
  3. 版本精确等于 `5.2.3` 但实算摘要与已登记 `sha256` 不一致 → 可选模式 `warn`、强制模式 `fail`（绝不自动放行）。
  4. 版本不符（如 `5.2.0` 对 `5.2.3`）→ 可选模式 `warn`、强制模式 `fail`。
  5. 未找到 Blender 且未设 `BEIMING_BLENDER` → 可选模式 `info`（不阻断 `npm run env:doctor` 与 CI `env-smoke`），强制模式 `fail`。
  6. 显式设置 `BEIMING_BLENDER` 但路径不存在、非可执行文件、或 `--version` 执行失败/输出不可解析 → `fail`（阻断）。
- **存储边界**：Blender 安装包、可执行文件与自带动态库均不入 git（沿用 D10）。

## 生效前待办清单

1. ~~升级 macOS 开发机~~：已于 2026-12-01 完成，`oidn-lock.json` 的 `darwin-arm64` 段已同步，见上面第 1 条。
2. ~~定 4.5.x 历史参考口径~~：已定为统一登记 `4.5.16`（实机装着、OIDN 2.3.3 构建档实际链接、能实采并复跑）；`4.5.11` 只作为 01 重制片当时出片所用版本的历史说明，见上面第 3 条。
3. **真机实采并回填 SHA-256**（`linux-x64`、`darwin-arm64` 已于 2026-12-01 完成，见上面第 1、2 条；`win32-x64` 仍待办）：在后续 `win32-x64` 工作站运行 `node tools/env/doctor.mjs --quick --json` 获取实机 `blender.runtime.data.sha256`，核对官方发行包后回填 `tools/env/spec.json` 的 `blender.knownBinaries`（更新 `sha256`、`status: "verified"`、`recordedAt`），待用户确认后将本草案转为生效。
   届时实采值应当等于下面这个取自官方发行包的摘要（2026-12-01 下载，压缩包摘要已与官方 `blender-5.2.3.sha256` 核对；因为还没有真机核对，暂不写进 `spec.json`）：
   - `win32-x64`：`blender-5.2.3-windows-x64.zip` 里的 `blender.exe`，`e546b2a0d81ae19bd5b306b668733102d91d23db2e2be02d68b7ecbe548af0a1`（113,041,880 字节）。
   不相等就说明那台机器装的不是官方发行包原样，先查清再回填。
