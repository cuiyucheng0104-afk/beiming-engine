#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
#
# Build, verify, register, and manage the containerized RTX 5090 GitHub Actions runner.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
image_name="beiming-rtx5090-runner:ubuntu24.04"
container_name="beiming-rtx5090-runner"
state_dir="${HOME}/.local/state/beiming-rtx5090-runner/state"
work_dir="${HOME}/.local/state/beiming-rtx5090-runner/work"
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
                         (default: $HOME/.local/state/beiming-rtx5090-runner/state)
  --work-dir <dir>       Host directory for runner job workspace
                         (default: $HOME/.local/state/beiming-rtx5090-runner/work)
  --shm-size <size>      Shared memory size for Chromium (default: 2g)

Commands:
  build [--uid <n>] [--gid <n>]
                         Build the Blender-free RTX 5090 runner container image.
  verify [--repo <dir>]  Run GPU/Vulkan, no-Blender, PTY secret-hygiene, and network/RO isolation checks
                         (with --repo, also verify headless Chromium hardware WebGL + three source).
  register --url <repo-url> [--name <name>] [--labels <labels>]
                         Register the runner into --state-dir via a no-echo PTY prompt (token read from stdin)
                         with --disableupdate enabled for immutable container operation.
                         Stop any running container sharing --state-dir before re-registering.
  start                  Start the persistent containerized runner (--restart=unless-stopped).
  stop                   Gracefully stop and remove the runner container (preserves state/work dirs).
  status                 Print container status and security settings.
  logs [docker args]     Show container logs.
EOF
}

require_opt_val() {
  local opt="$1"
  local count="$2"
  local val="${3:-}"
  if [ "$count" -lt 2 ] || [ -z "$val" ] || [[ "$val" == -* ]]; then
    echo "ERROR: option ${opt} requires a non-empty value not starting with '-'." >&2
    exit 2
  fi
}

validate_common() {
  if [[ ! "${image_name}" =~ ^[A-Za-z0-9][A-Za-z0-9._:/@-]*$ ]]; then
    echo "ERROR: invalid --image value: ${image_name}" >&2
    exit 2
  fi
  if [[ ! "${container_name}" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]; then
    echo "ERROR: invalid --container name: ${container_name}" >&2
    exit 2
  fi
  if [[ ! "${shm_size}" =~ ^[0-9]+[bkmgBKMG]?$ ]]; then
    echo "ERROR: invalid --shm-size value: ${shm_size}" >&2
    exit 2
  fi
}

require_image_present() {
  local err rc
  set +e
  err="$(docker image inspect -- "${image_name}" 2>&1 >/dev/null)"
  rc=$?
  set -e
  if [ "${rc}" -eq 0 ]; then
    return 0
  fi
  if printf '%s' "${err}" | grep -qiE 'no such (image|object)'; then
    echo "ERROR: Docker image not found: ${image_name}. Run 'run.sh build' first." >&2
    exit 2
  fi
  echo "ERROR: docker image inspect failed (exit ${rc}): ${err}" >&2
  exit 1
}

ensure_abs_dir() {
  local dir="$1"
  local mode="${2:-}"
  if [ -n "${mode}" ]; then
    (
      umask 077
      mkdir -p "${dir}"
      chmod "${mode}" "${dir}"
    )
  else
    mkdir -p "${dir}"
  fi
  (cd "${dir}" && pwd -P)
}

require_existing_abs_dir() {
  local dir="$1"
  if [ ! -d "${dir}" ]; then
    echo "ERROR: directory does not exist: ${dir}" >&2
    exit 2
  fi
  (cd "${dir}" && pwd -P)
}

container_exists() {
  local err rc
  set +e
  err="$(docker container inspect -- "${container_name}" 2>&1 >/dev/null)"
  rc=$?
  set -e
  if [ "${rc}" -eq 0 ]; then
    return 0
  fi
  if printf '%s' "${err}" | grep -qiE 'no such (container|object)'; then
    return 1
  fi
  echo "ERROR: docker container inspect failed (exit ${rc}): ${err}" >&2
  exit 1
}

check_state_dir_not_in_use() {
  local target_state="$1"
  if container_exists; then
    local running
    running="$(docker container inspect --format '{{.State.Running}}' -- "${container_name}")"
    if [ "${running}" = "true" ]; then
      echo "ERROR: container '${container_name}' is currently running; run 'run.sh stop' before re-registering." >&2
      exit 1
    fi
  fi
  local running_ids cid mounts src cname
  running_ids="$(docker ps -q)"
  if [ -n "${running_ids}" ]; then
    while IFS= read -r cid; do
      [ -n "${cid}" ] || continue
      mounts="$(docker container inspect --format '{{range .Mounts}}{{println .Source}}{{end}}' -- "${cid}")"
      while IFS= read -r src; do
        [ -n "${src}" ] || continue
        if [ -d "${src}" ] && [ -x "${src}" ]; then
          src="$(cd "${src}" 2>/dev/null && pwd -P || printf '%s' "${src}")"
        fi
        if [ "${src}" = "${target_state}" ]; then
          cname="$(docker container inspect --format '{{.Name}}' -- "${cid}")"
          echo "ERROR: state directory '${target_state}' is currently mounted by running container '${cname#/}' (${cid}); run 'run.sh stop' first." >&2
          exit 1
        fi
      done <<< "${mounts}"
    done <<< "${running_ids}"
  fi
}

stop_and_remove_existing_container() {
  if ! container_exists; then
    return 0
  fi
  local running
  running="$(docker container inspect --format '{{.State.Running}}' -- "${container_name}")"
  if [ "${running}" = "true" ]; then
    docker stop --time 30 -- "${container_name}" >/dev/null
  fi
  docker rm -- "${container_name}" >/dev/null
}

parse_common_flags() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --image) require_opt_val "$1" "$#" "${2:-}"; image_name="$2"; shift 2 ;;
      --container) require_opt_val "$1" "$#" "${2:-}"; container_name="$2"; shift 2 ;;
      --state-dir) require_opt_val "$1" "$#" "${2:-}"; state_dir="$2"; shift 2 ;;
      --work-dir) require_opt_val "$1" "$#" "${2:-}"; work_dir="$2"; shift 2 ;;
      --shm-size) require_opt_val "$1" "$#" "${2:-}"; shm_size="$2"; shift 2 ;;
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
      --uid) require_opt_val "$1" "$#" "${2:-}"; uid="$2"; shift 2 ;;
      --gid) require_opt_val "$1" "$#" "${2:-}"; gid="$2"; shift 2 ;;
      --image) require_opt_val "$1" "$#" "${2:-}"; image_name="$2"; shift 2 ;;
      *) echo "Unknown option for build: $1" >&2; exit 2 ;;
    esac
  done
  validate_common
  if [[ ! "${uid}" =~ ^[0-9]+$ ]] || [[ ! "${gid}" =~ ^[0-9]+$ ]]; then
    echo "ERROR: --uid and --gid must be non-negative integers." >&2
    exit 2
  fi
  docker build \
    --build-arg "RUNNER_UID=${uid}" \
    --build-arg "RUNNER_GID=${gid}" \
    -t "${image_name}" \
    "${SCRIPT_DIR}"
  echo "Built image: ${image_name}"
  docker image inspect --format 'Image ID: {{.Id}}' -- "${image_name}"
}

cmd_verify() {
  local repo_dir=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --repo) require_opt_val "$1" "$#" "${2:-}"; repo_dir="$2"; shift 2 ;;
      --image) require_opt_val "$1" "$#" "${2:-}"; image_name="$2"; shift 2 ;;
      --shm-size) require_opt_val "$1" "$#" "${2:-}"; shm_size="$2"; shift 2 ;;
      *) echo "Unknown option for verify: $1" >&2; exit 2 ;;
    esac
  done
  validate_common
  require_image_present

  echo "=== [1/5] GPU, Vulkan hardware passthrough, and unprivileged boundary ==="
  docker run --rm --gpus all \
    --cap-drop=ALL \
    --security-opt=no-new-privileges:true \
    --shm-size="${shm_size}" \
    -- "${image_name}" \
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

  echo "=== [2/5] Container-wide Blender executable count ==="
  docker run --rm --gpus all \
    --cap-drop=ALL \
    --security-opt=no-new-privileges:true \
    -- "${image_name}" \
    --check-no-blender

  echo "=== [3/5] PTY secret hygiene, --disableupdate, and state lock self-test ==="
  docker run --rm -i --gpus all \
    --cap-drop=ALL \
    --security-opt=no-new-privileges:true \
    -- "${image_name}" \
    bash -euo pipefail -s <<'VERIFY_PTY'
tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT
mock_home="${tmp}/runner"
mock_state="${tmp}/state"
mock_work="${tmp}/work"
mkdir -p "${mock_home}"
secret="PTY_TEST_ONLY_SECRET_VALUE_987654"
cat > "${mock_home}/config.sh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
printf "%s\n" "$@" > "$PWD/captured.argv"
tr "\0" "\n" < "/proc/$$/cmdline" > "$PWD/captured.cmdline"
tr "\0" "\n" < "/proc/$PPID/cmdline" > "$PWD/captured.parent_cmdline"
tr "\0" "\n" < "/proc/$$/environ" > "$PWD/captured.environ"
tr "\0" "\n" < "/proc/$PPID/environ" > "$PWD/captured.parent_environ"
printf "What is your runner register token? "
IFS= read -r tok
printf "%s" "$tok" > "$PWD/captured.token"
printf "\n[press Enter for Default]: "
IFS= read -r _grp
printf '{"agentName":"mock","disableUpdate":true}\n' > "$PWD/.runner"
printf '{"scheme":"OAuth"}\n' > "$PWD/.credentials"
printf '{"d":"mock"}\n' > "$PWD/.credentials_rsaparams"
echo "Mock registration OK"
MOCK
chmod 0755 "${mock_home}/config.sh"
out="$(printf "%s\n" "${secret}" | /usr/local/bin/runner-entrypoint.sh --register \
  --runner-home "${mock_home}" \
  --state-dir "${mock_state}" \
  --work-dir "${mock_work}" \
  --url "https://github.com/example/repo" \
  --name "mock-runner" \
  --labels "self-hosted,linux,x64,rtx5090" 2>&1)"
if printf "%s" "${out}" | grep -Fq "${secret}"; then
  echo "ERROR: token leaked to registration logs!" >&2; exit 1
fi
for f in captured.argv captured.cmdline captured.parent_cmdline captured.environ captured.parent_environ; do
  if grep -Fq "${secret}" "${mock_home}/${f}"; then
    echo "ERROR: token leaked to ${f}!" >&2; exit 1
  fi
done
if grep -Fq -- "--token" "${mock_home}/captured.cmdline"; then
  echo "ERROR: --token CLI flag must not be passed!" >&2; exit 1
fi
grep -Fxq -- "--disableupdate" "${mock_home}/captured.cmdline"
test "$(cat "${mock_home}/captured.token")" = "${secret}"
test "$(stat -c %a "${mock_state}")" = "700"
test "$(stat -c %a "${mock_state}/.credentials")" = "600"
test "$(stat -c %a "${mock_state}/.credentials_rsaparams")" = "600"
# Verify flock rejects concurrent registration when state dir is locked
(
  exec 8>"${mock_state}/.runner.lock"
  flock -n 8
  set +e
  lock_out="$(printf "%s\n" "${secret}" | /usr/local/bin/runner-entrypoint.sh --register \
    --runner-home "${mock_home}" \
    --state-dir "${mock_state}" \
    --work-dir "${mock_work}" \
    --url "https://github.com/example/repo" \
    --name "mock-runner" \
    --labels "self-hosted,linux,x64,rtx5090" 2>&1)"
  lock_rc=$?
  set -e
  test "${lock_rc}" -ne 0
  printf "%s" "${lock_out}" | grep -qi "locked"
)
echo "pty_token_hygiene_disableupdate_and_lock=ok"
VERIFY_PTY

  echo "=== [4/5] Isolation test (--network=none + read-only mount) ==="
  local ro_dir
  ro_dir="$(mktemp -d)"
  trap 'rm -rf "${ro_dir}"' RETURN
  printf 'readonly-probe\n' > "${ro_dir}/probe.txt"
  docker run --rm --gpus all \
    --network=none \
    --cap-drop=ALL \
    --security-opt=no-new-privileges:true \
    -v "${ro_dir}:/mnt/ro:ro" \
    -- "${image_name}" \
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
    echo "=== [5/5] Headless Chromium hardware WebGL + three frame source ==="
    local abs_repo
    abs_repo="$(require_existing_abs_dir "${repo_dir}")"
    docker run --rm --gpus all \
      --cap-drop=ALL \
      --security-opt=no-new-privileges:true \
      --shm-size="${shm_size}" \
      -v "${abs_repo}:/workspace:ro" \
      -w /workspace \
      -- "${image_name}" \
      bash -euo pipefail -c '
        node --input-type=module -e "const { browserOk } = await import(\"./tests/ci/browser.mjs\"); if (!browserOk) process.exit(3); console.log(\"browserOk=true\");"
        node tools/rtx/gpucheck.mjs --backends vulkan --angle vulkan --bench-frames 5 --json
        node --input-type=module -e "const { startSource } = await import(\"./beiming/host/page/host.mjs\"); const s = await startSource(); console.log(\"three_source_caps=\" + s.caps().id + \"@\" + s.caps().version); await s.stop(); console.log(\"three_source_boot_stop=ok\");"
      '
  else
    echo "=== [5/5] Skipped repo Chromium/three check (pass --repo <dir> to run) ==="
  fi
}

cmd_register() {
  local repo_url=""
  local name="${runner_name}"
  local labels="${runner_labels}"
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --url) require_opt_val "$1" "$#" "${2:-}"; repo_url="$2"; shift 2 ;;
      --name) require_opt_val "$1" "$#" "${2:-}"; name="$2"; shift 2 ;;
      --labels) require_opt_val "$1" "$#" "${2:-}"; labels="$2"; shift 2 ;;
      --state-dir) require_opt_val "$1" "$#" "${2:-}"; state_dir="$2"; shift 2 ;;
      --work-dir) require_opt_val "$1" "$#" "${2:-}"; work_dir="$2"; shift 2 ;;
      --image) require_opt_val "$1" "$#" "${2:-}"; image_name="$2"; shift 2 ;;
      --container) require_opt_val "$1" "$#" "${2:-}"; container_name="$2"; shift 2 ;;
      *) echo "Unknown option for register: $1" >&2; exit 2 ;;
    esac
  done
  validate_common
  if [[ ! "${repo_url}" =~ ^https://[^[:space:]]+$ ]]; then
    echo "ERROR: --url must be a valid https:// repository URL." >&2
    exit 2
  fi
  require_image_present

  local abs_state abs_work
  abs_state="$(ensure_abs_dir "${state_dir}" 700)"
  check_state_dir_not_in_use "${abs_state}"
  abs_work="$(ensure_abs_dir "${work_dir}")"
  docker run --rm -i --gpus all \
    --cap-drop=ALL \
    --security-opt=no-new-privileges:true \
    -v "${abs_state}:/runner-state" \
    -v "${abs_work}:/runner-work" \
    -- "${image_name}" \
    --register \
    --url "${repo_url}" \
    --name "${name}" \
    --labels "${labels}"
}

cmd_start() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --state-dir) require_opt_val "$1" "$#" "${2:-}"; state_dir="$2"; shift 2 ;;
      --work-dir) require_opt_val "$1" "$#" "${2:-}"; work_dir="$2"; shift 2 ;;
      --image) require_opt_val "$1" "$#" "${2:-}"; image_name="$2"; shift 2 ;;
      --container) require_opt_val "$1" "$#" "${2:-}"; container_name="$2"; shift 2 ;;
      --shm-size) require_opt_val "$1" "$#" "${2:-}"; shm_size="$2"; shift 2 ;;
      *) echo "Unknown option for start: $1" >&2; exit 2 ;;
    esac
  done
  validate_common
  require_image_present

  local abs_state abs_work
  abs_state="$(require_existing_abs_dir "${state_dir}")"
  if [ ! -f "${abs_state}/.runner" ] || [ ! -f "${abs_state}/.credentials" ]; then
    echo "ERROR: ${abs_state} is not registered yet. Run 'run.sh register' first." >&2
    exit 2
  fi
  abs_work="$(ensure_abs_dir "${work_dir}")"

  stop_and_remove_existing_container

  local cid running
  cid="$(docker run -d \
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
    -v "${abs_state}:/runner-state" \
    -v "${abs_work}:/runner-work" \
    -- "${image_name}")"
  if [[ ! "${cid}" =~ ^[0-9a-f]{12,64}$ ]]; then
    echo "ERROR: docker run did not return a valid container ID: ${cid}" >&2
    exit 1
  fi
  running="$(docker container inspect --format '{{.State.Running}}' -- "${cid}")"
  if [ "${running}" != "true" ]; then
    echo "ERROR: container ${container_name} (${cid}) is not running (State.Running=${running})." >&2
    docker logs --tail 30 -- "${cid}" >&2 || true
    exit 1
  fi
  echo "Started container: ${container_name} (${cid})"
}

cmd_stop() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --container) require_opt_val "$1" "$#" "${2:-}"; container_name="$2"; shift 2 ;;
      *) echo "Unknown option for stop: $1" >&2; exit 2 ;;
    esac
  done
  validate_common
  if container_exists; then
    stop_and_remove_existing_container
    echo "Stopped and removed container: ${container_name}"
  else
    echo "Container not present: ${container_name}"
  fi
}

cmd_status() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --container) require_opt_val "$1" "$#" "${2:-}"; container_name="$2"; shift 2 ;;
      *) echo "Unknown option for status: $1" >&2; exit 2 ;;
    esac
  done
  validate_common
  docker ps -a --filter "name=^/${container_name}$"
  if container_exists; then
    docker container inspect --format 'Image={{.Config.Image}} Privileged={{.HostConfig.Privileged}} SecurityOpt={{.HostConfig.SecurityOpt}} CapDrop={{.HostConfig.CapDrop}} Restart={{.HostConfig.RestartPolicy.Name}} ShmSize={{.HostConfig.ShmSize}}' -- "${container_name}"
  fi
}

cmd_logs() {
  validate_common
  docker logs "$@" -- "${container_name}"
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
