# RTX 5090 自托管运行器容器化（无 Blender 隔离）

本目录提供用于 `.github/workflows/conformance-5090.yml` 的可复现自托管运行器容器镜像与启停脚本。

## 安全与防作弊边界

- **无 Blender 强约束**：镜像基于 Ubuntu 24.04 + NVIDIA Vulkan/EGL 运行时 + 固定版本 Node.js 24 + Playwright Chromium Headless Shell + GitHub Actions Runner，明确不安装 Blender；镜像构建末段内建强断言，容器启动时再次自检，确保容器内不存在 Blender 可执行文件。
- **非特权最小权限**：容器以非 root 用户（`runner`）运行，默认 `--cap-drop=ALL`、`--security-opt=no-new-privileges:true`，不使用 `--privileged`，不挂载 Docker socket。
- **凭据不入仓库且不留环境变量**：注册令牌通过标准输入传入一次性注册容器（`--rm`），注册完成后持久化到宿主机受保护目录（`0700`，凭据文件 `0600`），常驻运行器容器不携带注册令牌。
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

# 2. 不停服预检：GPU/Vulkan、无 Blender 计数、断网与只读挂载隔离
bash tools/rtx/runner-container/run.sh verify

#    附加已安装 node_modules 的仓库目录，实测无头 Chromium 硬件渲染与 three 帧源
bash tools/rtx/runner-container/run.sh verify --repo /path/to/beiming-engine

# 3. 一次性注册运行器（令牌经 stdin 传入，避免出现在进程参数或容器元数据中）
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

## 停机切换与回滚要点

1. 切换前通过 `gh api repos/<owner>/<repo>/actions/runners` 确认当前运行器 `busy=false` 且无正在执行的 `conformance-5090` 作业。
2. 停用旧宿主机 systemd 服务并保留原目录作为回滚备份，再按上文步骤 3–4 注册并启动容器化运行器。
3. 如需回滚：执行 `run.sh stop` 停止容器，重新启用旧宿主机 systemd 服务即可恢复。
