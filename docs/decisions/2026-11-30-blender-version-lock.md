# 2026-11-30 · Blender 主版本与二进制哈希锁定（U9 草案）

读者｜维护者与全部 agent　状态｜草案 / 待真机哈希实采与 4.5.x 口径拍板　依据｜[基线决策页](2026-11-10-industrial-baseline.md)（D09、D10）与本仓实机盘点（2026-11-30）

| 编号 | 事项 | 决定 | 来源 |
|---|---|---|---|
| D15 | Blender 主版本与二进制哈希锁（帧源 / 标准答案机 / 资产工具） | 三种角色（Blender 帧源 `beiming/sources/blender/`、核心对拍标准答案机、资产与场景包工具）统一锁定 **Blender 5.2.3 LTS**，在 [`tools/env/spec.json`](../../tools/env/spec.json) 的 `blender` 段登记锁定版本号、按平台-架构（`darwin-arm64`、`linux-x64`、`win32-x64`）的主可执行文件 SHA-256 与跨平台安装修复提示，由 `tools/env/doctor.mjs` 的 `blender.runtime` 项只读核对。未安装 Blender 且未设 `BEIMING_BLENDER` 的环境（包括 GitHub Actions CI）仅报 `info`、退出码仍为 0；显式设置 `BEIMING_BLENDER` 但路径失效或无法执行时判失败。在各平台真机实采哈希并由用户拍板 4.5.x 历史参考口径之前，本条目保持草案状态。 | 待用户确认（2026-11-30 草案） |

## 当前双机与历史构建档漂移盘点

1. **主力开发机（macOS arm64）**：当前实机安装为 **Blender 5.2.0 LTS**，与目标主锁 **5.2.3 LTS** 存在 3 个修订号漂移；[`beiming/sources/core/chassis/oidn-lock.json`](../../beiming/sources/core/chassis/oidn-lock.json) 中 `darwin-arm64` 段目前亦对应 Blender 5.2.0 自带的 OIDN 2.5.0 动态库。
2. **Linux RTX 5090 标准答案机（linux-x64）**：已运行 **Blender 5.2.3 LTS**，核心内核移植与第 2 级白炉/成像对拍均以 Cycles（Blender 5.2.3）为参考；`oidn-lock.json` 的 `linux-x64` 段已对应该版本自带的 OIDN 2.5.0 动态库，但 Blender 主可执行文件本身的 SHA-256 尚未实采回填进 `tools/env/spec.json`。
3. **4.5.x 历史参考版本分歧**：原 U9 / L28 规划将 `4.5.11` 记为 01 重制片第 7 级历史参考版本；而 `#270` 合入的 RTX 5090 OIDN 2.3.3 构建档（`oidn-lock.json` 的 `oidn23` 段）实际链接的是 **Blender 4.5.16** 自带的 OIDN 2.3.3（且 macOS 侧未安装 Blender 4.5）。两处口径尚未合并对齐，现保留在 `spec.json` 的 `blender.legacyReference` 中等待用户拍板。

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

1. **升级 macOS 开发机**：将本机 macOS arm64 的 Blender 从 `5.2.0 LTS` 升级至 `5.2.3 LTS`，并同步复核 `beiming/sources/core/chassis/oidn-lock.json` 的 `darwin-arm64` 段。
2. **用户拍板 4.5.x 历史参考口径**：明确 01 重制片第 7 级历史参考继续保留 `4.5.11`、统一对齐到 `#270` 实机已用的 `4.5.16`，还是区分两者用途并行登记。
3. **真机实采并回填 SHA-256**：在 `darwin-arm64`（升级至 5.2.3 后）、`linux-x64`（RTX 5090 标准答案机）及后续 `win32-x64` 工作站运行 `node tools/env/doctor.mjs --quick --json` 获取实机 `blender.runtime.data.sha256`，核对官方发行包后回填 `tools/env/spec.json` 的 `blender.knownBinaries`（更新 `sha256`、`status: "verified"`、`recordedAt`），待用户确认后将本草案转为生效。
