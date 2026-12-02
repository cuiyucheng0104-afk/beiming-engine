# RTX 5090 自托管运行器容器化（无 Blender 隔离）

本目录提供用于 `.github/workflows/conformance-5090.yml` 的可复现自托管运行器容器镜像与启停脚本。

## 安全与防作弊边界

- **无 Blender 强约束**：镜像基于摘要锁定的 Ubuntu 24.04 CUDA 运行时 + NVIDIA Vulkan/EGL 运行时 + SHA-256 锁定 Node.js 24 + 完整性校验的 Playwright Chromium Headless Shell + SHA-256 锁定 GitHub Actions Runner，明确不安装 Blender；镜像构建末段、容器启动时与 CI 作业均采用统一口径核查解析后的可执行普通文件（`blender`、`blender-launcher`、`blender-softwaregl`），不静默吞掉目录扫描错误。
- **非特权最小权限**：容器以非 root 用户（`runner`）运行，默认 `--cap-drop=ALL`、`--security-opt=no-new-privileges:true`，不使用 `--privileged`，不挂载 Docker socket。
- **凭据不入仓库、命令行或环境**：注册令牌经标准输入送入一次性注册容器（`--rm`），由入口脚本通过关闭回显的受控 PTY 交互式交给 `config.sh` 保密提示（**不传 `--token` 命令行参数**，不出现在 `/proc/<pid>/cmdline`、进程环境或日志输出中）；状态目录默认位于仓库外（`$HOME/.local/state/beiming-rtx5090-runner/state`），以 `umask 077` 与原子替换落盘（目录 `0700`、凭据文件 `0600`）。
- **不可变容器升级纪律（`--disableupdate`）**：注册时强制启用 `--disableupdate` 关闭运行时自动更新，避免上游自动更新与容器 PID 1 退出冲突导致重启循环；升级运行器版本统一通过更新 `Dockerfile` 中的 `RUNNER_VERSION` / `RUNNER_SHA256`、重建镜像并执行 `run.sh start` 替换容器完成。
- **硬件 GPU 直通**：通过 NVIDIA Container Toolkit（`--gpus all`）透传 Vulkan ICD 与 EGL 驱动，默认 `BEIMING_ANGLE=vulkan`，不安装软件 Vulkan ICD（避免静默回落软件渲染）。

## 前置条件

宿主机需具备：

- Docker Engine（支持 `--gpus all`）
- NVIDIA 显卡驱动与 NVIDIA Container Toolkit（`nvidia-ctk` / `nvidia-container-runtime`）
- 仓库注册自托管运行器所需的 GitHub 权限（通过 `gh api` 动态换取短期注册令牌）

## 用法

```bash
# 1. 构建镜像（自动对齐当前宿主 UID/GID）
bash tools/rtx/runner-container/run.sh build

# 2. 不停服预检：GPU/Vulkan、无 Blender 核查、PTY 令牌隔离与 --disableupdate 自检、断网与只读挂载隔离
bash tools/rtx/runner-container/run.sh verify

#    附加已安装 node_modules 的仓库目录，实测无头 Chromium 硬件渲染与 three 帧源
bash tools/rtx/runner-container/run.sh verify --repo /path/to/beiming-engine

# 3. 一次性注册运行器（令牌经 stdin 传入受控 PTY，不经 --token 命令行参数，默认带 --disableupdate）
gh api -X POST repos/<owner>/<repo>/actions/runners/registration-token --jq .token \
  | bash tools/rtx/runner-container/run.sh register \
      --state-dir /path/to/runner-state \
      --work-dir /path/to/runner-work \
      --url https://github.com/<owner>/<repo> \
      --name rtx5090-container \
      --labels self-hosted,linux,x64,rtx5090

# 4. 启动常驻容器化运行器（restart=unless-stopped，宿主机重启后自动恢复）
bash tools/rtx/runner-container/run.sh start \
  --state-dir /path/to/runner-state \
  --work-dir /path/to/runner-work

# 5. 查看状态 / 日志 / 停止
bash tools/rtx/runner-container/run.sh status
bash tools/rtx/runner-container/run.sh logs --tail 50
bash tools/rtx/runner-container/run.sh stop
```

## 升级、切换与回滚要点

1. **停机切换**：切换前通过 `gh api repos/<owner>/<repo>/actions/runners` 确认当前运行器 `busy=false` 且无正在执行的 `conformance-5090` 作业；停用旧宿主机 systemd 服务并保留原目录作为回滚备份，再执行步骤 3–4 注册并启动容器化运行器。
2. **重新注册前必须先停旧容器**：对已有 `--state-dir` 执行重新注册（包括从早期未启用 `--disableupdate` 的旧状态切换为禁用自动更新）前，**必须先执行 `run.sh stop` 停止正在使用该状态目录的容器**，否则可能与运行中实例冲突。`run.sh register` 会在调用 Docker 前校验无运行中容器挂载同一状态目录，容器入口亦通过 `.runner.lock`（`flock` 独占锁）双层拦截并发写凭据。
3. **版本升级**：因已启用 `--disableupdate`，升级运行器或基础依赖时请先更新 `Dockerfile` 的版本与校验值，执行 `run.sh build` 与 `run.sh verify`，在确认无在跑作业后执行 `run.sh start` 优雅停机并切换至新镜像（复用原有 `--state-dir` 无需重新注册）。
4. **回滚**：执行 `run.sh stop` 停止容器，重新启用旧宿主机 systemd 服务即可恢复。
