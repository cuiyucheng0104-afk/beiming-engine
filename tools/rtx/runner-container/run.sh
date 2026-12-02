#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
#
# Build, verify, register, and manage the containerized RTX 5090 GitHub Actions runner.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
image_name="beiming-rtx5090-runner:ubuntu24.04"
container_name="beiming-rtx5090-runner"
state_dir="$PWD/.runner-state"
work_dir="$PWD/.runner-work"
runner_name="rtx5090-container"
runner_labels="self-hosted,linux,x64,rtx5090"
shm_size="2g"

usage() {
  cat <<'EOF'
Usage: run.sh [global options] <command> [command options]

Global options:
  --image <tag>          Docker image tag (default: beiming-rtx5090-runner:ubuntu24.04)
  --container <name>     Docker container name (default: beiming-rtx5090-runner)
  --state-dir <dir>      Host directory for persisted runner credentials/state
  --work-dir <dir>       Host directory for runner job workspace
  --shm-size <size>      Shared memory size for Chromium (default: 2g)

Commands:
  build [--uid <n>] [--gid <n>]
                         Build the Blender-free RTX 5090 runner container image.
  verify [--repo <dir>]  Run GPU/Vulkan, no-Blender, and network/RO isolation checks
                         (with --repo, also verify headless Chromium hardware WebGL + three source).
  register --url <repo-url> [--name <name>] [--labels <labels>]
                         Register the runner into --state-dir using a registration token read from stdin.
  start                  Start the persistent containerized runner (--restart=unless-stopped).
  stop                   Stop and remove the running runner container (preserves state/work dirs).
  status                 Print container status and security settings.
  logs [docker args]     Show container logs.
EOF
}

parse_common_flags() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --image) image_name="${2:-}"; shift 2 ;;
      --container) container_name="${2:-}"; shift 2 ;;
      --state-dir) state_dir="${2:-}"; shift 2 ;;
      --work-dir) work_dir="${2:-}"; shift 2 ;;
      --shm-size) shm_size="${2:-}"; shift 2 ;;
      *) break ;;
    esac
  done
  REMAINING_ARGS=("$@")
}

cmd_build() {
  local uid gid
  uid="$(id -u)"
  gid="$(id -g)"
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --uid) uid="${2:-}"; shift 2 ;;
      --gid) gid="${2:-}"; shift 2 ;;
      --image) image_name="${2:-}"; shift 2 ;;
      *) echo "Unknown option for build: $1" >&2; exit 2 ;;
    esac
  done
  docker build \
    --build-arg "RUNNER_UID=${uid}" \
    --build-arg "RUNNER_GID=${gid}" \
    -t "${image_name}" \
    "${SCRIPT_DIR}"
  echo "Built image: ${image_name}"
  docker image inspect --format 'Image ID: {{.Id}}' "${image_name}"
}

cmd_verify() {
  local repo_dir=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --repo) repo_dir="${2:-}"; shift 2 ;;
      --image) image_name="${2:-}"; shift 2 ;;
      --shm-size) shm_size="${2:-}"; shift 2 ;;
      *) echo "Unknown option for verify: $1" >&2; exit 2 ;;
    esac
  done

  echo "=== [1/4] GPU, Vulkan hardware passthrough, and unprivileged boundary ==="
  docker run --rm --gpus all \
    --cap-drop=ALL \
    --security-opt=no-new-privileges:true \
    --shm-size="${shm_size}" \
    "${image_name}" \
    bash -euo pipefail -c '
      echo "--- identity & security ---"
      id
      grep -E "^(NoNewPrivs|CapEff|CapPrm|CapInh|Seccomp):" /proc/self/status
      grep -q "^NoNewPrivs:[[:space:]]*1$" /proc/self/status
      grep -q "^CapEff:[[:space:]]*0000000000000000$" /proc/self/status
      test ! -e /var/run/docker.sock
      echo "--- nvidia-smi ---"
      nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv
      echo "--- vulkaninfo ---"
      vulkaninfo --summary | grep -E "deviceName|deviceType|apiVersion|driverName|driverInfo"
      vulkaninfo --summary | grep -q "PHYSICAL_DEVICE_TYPE_DISCRETE_GPU"
    '

  echo "=== [2/4] Container-wide Blender executable count ==="
  docker run --rm --gpus all \
    --cap-drop=ALL \
    --security-opt=no-new-privileges:true \
    "${image_name}" \
    bash -euo pipefail -c '
      ! command -v blender
      ! which blender >/dev/null 2>&1
      count="$({ find / -xdev \( -name "blender" -o -name "blender-*" \) \( -type f -o -type l \) -perm /111 2>/dev/null || true; } | wc -l | tr -d " ")"
      echo "blender_executable_count=${count}"
      test "${count}" -eq 0
    '

  echo "=== [3/4] Isolation test (--network=none + read-only mount) ==="
  local ro_dir
  ro_dir="$(mktemp -d)"
  trap 'rm -rf "${ro_dir}"' RETURN
  printf 'readonly-probe\n' > "${ro_dir}/probe.txt"
  docker run --rm --gpus all \
    --network=none \
    --cap-drop=ALL \
    --security-opt=no-new-privileges:true \
    -v "${ro_dir}:/mnt/ro:ro" \
    "${image_name}" \
    bash -euo pipefail -c '
      test "$(cat /mnt/ro/probe.txt)" = "readonly-probe"
      if touch /mnt/ro/should-fail 2>/dev/null; then
        echo "ERROR: read-only mount was writable!" >&2
        exit 1
      fi
      echo "ro_mount_write_blocked=ok"
      if curl -fsS --connect-timeout 3 https://example.com >/dev/null 2>&1; then
        echo "ERROR: network access succeeded under --network=none!" >&2
        exit 1
      fi
      echo "network_none_blocked=ok"
    '

  if [ -n "${repo_dir}" ]; then
    echo "=== [4/4] Headless Chromium hardware WebGL + three frame source ==="
    local abs_repo
    abs_repo="$(cd "${repo_dir}" && pwd)"
    docker run --rm --gpus all \
      --cap-drop=ALL \
      --security-opt=no-new-privileges:true \
      --shm-size="${shm_size}" \
      -v "${abs_repo}:/workspace:ro" \
      -w /workspace \
      "${image_name}" \
      bash -euo pipefail -c '
        node --input-type=module -e "const { browserOk } = await import(\"./tests/ci/browser.mjs\"); if (!browserOk) process.exit(3); console.log(\"browserOk=true\");"
        node tools/rtx/gpucheck.mjs --backends vulkan --angle vulkan --bench-frames 5 --json
        node --input-type=module -e "const { startSource } = await import(\"./beiming/host/page/host.mjs\"); const s = await startSource(); console.log(\"three_source_caps=\" + s.caps().id + \"@\" + s.caps().version); await s.stop(); console.log(\"three_source_boot_stop=ok\");"
      '
  else
    echo "=== [4/4] Skipped repo Chromium/three check (pass --repo <dir> to run) ==="
  fi
}

cmd_register() {
  local repo_url=""
  local name="${runner_name}"
  local labels="${runner_labels}"
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --url) repo_url="${2:-}"; shift 2 ;;
      --name) name="${2:-}"; shift 2 ;;
      --labels) labels="${2:-}"; shift 2 ;;
      --state-dir) state_dir="${2:-}"; shift 2 ;;
      --work-dir) work_dir="${2:-}"; shift 2 ;;
      --image) image_name="${2:-}"; shift 2 ;;
      *) echo "Unknown option for register: $1" >&2; exit 2 ;;
    esac
  done
  if [ -z "${repo_url}" ]; then
    echo "ERROR: --url <repo-url> is required." >&2
    exit 2
  fi
  mkdir -p "${state_dir}" "${work_dir}"
  chmod 700 "${state_dir}"
  docker run --rm -i --gpus all \
    --cap-drop=ALL \
    --security-opt=no-new-privileges:true \
    -v "${state_dir}:/runner-state" \
    -v "${work_dir}:/runner-work" \
    "${image_name}" \
    --register \
    --url "${repo_url}" \
    --name "${name}" \
    --labels "${labels}"
}

cmd_start() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --state-dir) state_dir="${2:-}"; shift 2 ;;
      --work-dir) work_dir="${2:-}"; shift 2 ;;
      --image) image_name="${2:-}"; shift 2 ;;
      --container) container_name="${2:-}"; shift 2 ;;
      --shm-size) shm_size="${2:-}"; shift 2 ;;
      *) echo "Unknown option for start: $1" >&2; exit 2 ;;
    esac
  done
  if [ ! -f "${state_dir}/.runner" ] || [ ! -f "${state_dir}/.credentials" ]; then
    echo "ERROR: ${state_dir} is not registered yet. Run 'run.sh register' first." >&2
    exit 2
  fi
  mkdir -p "${work_dir}"
  if docker ps -a --format '{{.Names}}' | grep -qx "${container_name}"; then
    docker stop --time 30 "${container_name}" >/dev/null || true
    docker rm "${container_name}" >/dev/null || true
  fi
  docker run -d \
    --name "${container_name}" \
    --hostname "${container_name}" \
    --restart=unless-stopped \
    --gpus all \
    --cap-drop=ALL \
    --security-opt=no-new-privileges:true \
    --shm-size="${shm_size}" \
    -e "BEIMING_ANGLE=vulkan" \
    -e "PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright" \
    -e "RUNNER_TOOL_CACHE=/opt/hostedtoolcache" \
    -v "${state_dir}:/runner-state" \
    -v "${work_dir}:/runner-work" \
    "${image_name}"
  echo "Started container: ${container_name}"
}

cmd_stop() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --container) container_name="${2:-}"; shift 2 ;;
      *) echo "Unknown option for stop: $1" >&2; exit 2 ;;
    esac
  done
  if docker ps -a --format '{{.Names}}' | grep -qx "${container_name}"; then
    docker stop --time 30 "${container_name}" >/dev/null || true
    docker rm "${container_name}" >/dev/null || true
    echo "Stopped and removed container: ${container_name}"
  else
    echo "Container not present: ${container_name}"
  fi
}

cmd_status() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --container) container_name="${2:-}"; shift 2 ;;
      *) echo "Unknown option for status: $1" >&2; exit 2 ;;
    esac
  done
  docker ps -a --filter "name=^/${container_name}$"
  if docker ps -a --format '{{.Names}}' | grep -qx "${container_name}"; then
    docker inspect --format 'Image={{.Config.Image}} Privileged={{.HostConfig.Privileged}} SecurityOpt={{.HostConfig.SecurityOpt}} CapDrop={{.HostConfig.CapDrop}} Restart={{.HostConfig.RestartPolicy.Name}} ShmSize={{.HostConfig.ShmSize}}' "${container_name}"
  fi
}

cmd_logs() {
  docker logs "$@" "${container_name}"
}

parse_common_flags "$@"
set -- "${REMAINING_ARGS[@]}"
cmd="${1:-}"
[ -n "${cmd}" ] || { usage; exit 2; }
shift

case "${cmd}" in
  build) cmd_build "$@" ;;
  verify) cmd_verify "$@" ;;
  register) cmd_register "$@" ;;
  start) cmd_start "$@" ;;
  stop) cmd_stop "$@" ;;
  status) cmd_status "$@" ;;
  logs) cmd_logs "$@" ;;
  -h|--help|help) usage ;;
  *) echo "Unknown command: ${cmd}" >&2; usage; exit 2 ;;
esac
