#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
#
# Container entrypoint for the Blender-free RTX 5090 GitHub Actions runner.
set -euo pipefail

RUNNER_HOME="/opt/actions-runner"
STATE_DIR="/runner-state"
WORK_DIR="/runner-work"
STATE_FILES=(.runner .runner_migrated .credentials .credentials_rsaparams .env .path)

check_no_blender() {
  if command -v blender >/dev/null 2>&1 || command -v blender-launcher >/dev/null 2>&1; then
    echo "ERROR: blender executable detected in PATH; aborting." >&2
    return 3
  fi
  local found
  found="$(find / -xdev -maxdepth 4 \( -name 'blender' -o -name 'blender-*' \) \( -type f -o -type l \) -perm /111 2>/dev/null || true)"
  if [ -n "$found" ]; then
    echo "ERROR: blender executable detected in container filesystem: $found" >&2
    return 3
  fi
  return 0
}

write_runner_env() {
  cat > "${RUNNER_HOME}/.env" <<EOF
BEIMING_ANGLE=${BEIMING_ANGLE:-vulkan}
PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-/opt/ms-playwright}
RUNNER_TOOL_CACHE=${RUNNER_TOOL_CACHE:-/opt/hostedtoolcache}
EOF
  printf '%s\n' '/usr/local/bin:/usr/bin:/bin' > "${RUNNER_HOME}/.path"
}

save_state() {
  mkdir -p "${STATE_DIR}"
  local f
  for f in "${STATE_FILES[@]}"; do
    if [ -f "${RUNNER_HOME}/${f}" ]; then
      cp -f "${RUNNER_HOME}/${f}" "${STATE_DIR}/${f}"
    fi
  done
  for f in .credentials .credentials_rsaparams; do
    if [ -f "${STATE_DIR}/${f}" ]; then
      chmod 600 "${STATE_DIR}/${f}"
    fi
  done
}

restore_state() {
  local f
  for f in "${STATE_FILES[@]}"; do
    if [ -f "${STATE_DIR}/${f}" ]; then
      cp -f "${STATE_DIR}/${f}" "${RUNNER_HOME}/${f}"
    fi
  done
  for f in .credentials .credentials_rsaparams; do
    if [ -f "${RUNNER_HOME}/${f}" ]; then
      chmod 600 "${RUNNER_HOME}/${f}"
    fi
  done
}

register_runner() {
  check_no_blender
  local repo_url=""
  local name="rtx5090-container"
  local labels="self-hosted,linux,x64,rtx5090"
  local token=""

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --url) repo_url="${2:-}"; shift 2 ;;
      --name) name="${2:-}"; shift 2 ;;
      --labels) labels="${2:-}"; shift 2 ;;
      --state-dir) STATE_DIR="${2:-}"; shift 2 ;;
      --work-dir) WORK_DIR="${2:-}"; shift 2 ;;
      *)
        echo "ERROR: unknown option for --register: $1" >&2
        exit 2
        ;;
    esac
  done

  if [ ! -t 0 ]; then
    IFS= read -r token || true
    token="$(printf '%s' "$token" | tr -d '\r\n')"
  fi

  if [ -z "${repo_url}" ]; then
    echo "ERROR: --url <repo-url> is required for registration." >&2
    exit 2
  fi
  if [ -z "${token}" ]; then
    echo "ERROR: registration token must be piped on stdin." >&2
    exit 2
  fi

  mkdir -p "${STATE_DIR}" "${WORK_DIR}"
  cd "${RUNNER_HOME}"
  ./config.sh \
    --unattended \
    --replace \
    --url "${repo_url}" \
    --token "${token}" \
    --name "${name}" \
    --labels "${labels}" \
    --work "${WORK_DIR}"
  unset token

  write_runner_env
  save_state
  echo "Runner registered cleanly: name=${name} labels=${labels}"
}

if [ "$#" -gt 0 ]; then
  case "$1" in
    --register)
      shift
      register_runner "$@"
      exit 0
      ;;
    --check-no-blender)
      check_no_blender
      echo "OK: no blender executable found in container."
      exit 0
      ;;
    *)
      exec "$@"
      ;;
  esac
fi

check_no_blender

if [ ! -f "${STATE_DIR}/.runner" ] || [ ! -f "${STATE_DIR}/.credentials" ]; then
  echo "ERROR: runner state not found in ${STATE_DIR}. Run registration first." >&2
  exit 2
fi

restore_state
write_runner_env
mkdir -p "${WORK_DIR}"

cd "${RUNNER_HOME}"
child_pid=""
on_signal() {
  if [ -n "${child_pid}" ] && kill -0 "${child_pid}" 2>/dev/null; then
    kill -TERM "${child_pid}" 2>/dev/null || true
    wait "${child_pid}" 2>/dev/null || true
  fi
  save_state
  exit 0
}
trap on_signal TERM INT

./bin/Runner.Listener run &
child_pid=$!
set +e
wait "${child_pid}"
rc=$?
set -e
save_state
exit "${rc}"
