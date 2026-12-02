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
SECRET_FILES=(.credentials .credentials_rsaparams)
SCAN_DIRS=(/bin /sbin /usr/bin /usr/sbin /usr/local/bin /usr/local/sbin /opt /snap /var/lib/flatpak "${HOME}/.local/bin" "${HOME}/bin")

require_opt_val() {
  local opt="$1"
  local count="$2"
  local val="${3:-}"
  if [ "$count" -lt 2 ] || [ -z "$val" ] || [[ "$val" == -* ]]; then
    echo "ERROR: option ${opt} requires a non-empty value not starting with '-'." >&2
    exit 2
  fi
}

acquire_state_lock() {
  local old_umask
  old_umask="$(umask)"
  umask 077
  mkdir -p "${STATE_DIR}"
  chmod 700 "${STATE_DIR}"
  exec 9>"${STATE_DIR}/.runner.lock"
  umask "${old_umask}"
  if ! flock -n 9; then
    echo "ERROR: state directory ${STATE_DIR} is currently locked by another running container or process; run 'run.sh stop' first." >&2
    exit 1
  fi
}

check_no_blender() {
  local name resolved w_resolved d out p find_rc
  for name in blender blender-launcher blender-softwaregl; do
    resolved="$(command -v "$name" 2>/dev/null || true)"
    if [ -n "$resolved" ] && [ -f "$resolved" ] && [ -x "$resolved" ]; then
      echo "ERROR: blender executable detected in PATH: ${resolved}" >&2
      return 3
    fi
    if command -v which >/dev/null 2>&1; then
      w_resolved="$(which "$name" 2>/dev/null || true)"
      if [ -n "$w_resolved" ] && [ -f "$w_resolved" ] && [ -x "$w_resolved" ]; then
        echo "ERROR: blender executable detected in PATH: ${w_resolved}" >&2
        return 3
      fi
    fi
  done

  for d in "${SCAN_DIRS[@]}"; do
    [ -d "$d" ] || continue
    set +e
    out="$(find "$d" -maxdepth 4 \( -name 'blender' -o -name 'blender-launcher' -o -name 'blender-softwaregl' \) \( -type f -o -type l \))"
    find_rc=$?
    set -e
    if [ "$find_rc" -ne 0 ]; then
      echo "ERROR: failed scanning directory (exit ${find_rc}): ${d}" >&2
      return 3
    fi
    while IFS= read -r p; do
      if [ -n "$p" ] && [ -f "$p" ] && [ -x "$p" ]; then
        echo "ERROR: blender executable detected in container filesystem: ${p}" >&2
        return 3
      fi
    done <<< "$out"
  done
  return 0
}

is_secret_file() {
  local target="$1" f
  for f in "${SECRET_FILES[@]}"; do
    [ "$f" = "$target" ] && return 0
  done
  return 1
}

atomic_copy_file() {
  local src="$1" dest_dir="$2" name="$3" mode="$4"
  (
    umask 077
    local tmp
    tmp="$(mktemp "${dest_dir}/.${name}.tmp.XXXXXX")"
    cp -f "${src}" "${tmp}"
    chmod "${mode}" "${tmp}"
    mv -f "${tmp}" "${dest_dir}/${name}"
  )
}

write_runner_env() {
  (
    umask 077
    local tmp_env tmp_path
    tmp_env="$(mktemp "${RUNNER_HOME}/.env.tmp.XXXXXX")"
    cat > "${tmp_env}" <<EOF
BEIMING_ANGLE=${BEIMING_ANGLE:-vulkan}
PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-/opt/ms-playwright}
RUNNER_TOOL_CACHE=${RUNNER_TOOL_CACHE:-/opt/hostedtoolcache}
EOF
    chmod 600 "${tmp_env}"
    mv -f "${tmp_env}" "${RUNNER_HOME}/.env"

    tmp_path="$(mktemp "${RUNNER_HOME}/.path.tmp.XXXXXX")"
    printf '%s\n' '/usr/local/bin:/usr/bin:/bin' > "${tmp_path}"
    chmod 600 "${tmp_path}"
    mv -f "${tmp_path}" "${RUNNER_HOME}/.path"
  )
}

save_state() {
  (
    umask 077
    mkdir -p "${STATE_DIR}"
    chmod 700 "${STATE_DIR}"
  )
  local f mode
  for f in "${STATE_FILES[@]}"; do
    if [ -f "${RUNNER_HOME}/${f}" ]; then
      mode="600"
      is_secret_file "$f" || mode="600"
      atomic_copy_file "${RUNNER_HOME}/${f}" "${STATE_DIR}" "${f}" "${mode}"
    fi
  done
}

restore_state() {
  local f
  for f in "${STATE_FILES[@]}"; do
    if [ -f "${STATE_DIR}/${f}" ]; then
      atomic_copy_file "${STATE_DIR}/${f}" "${RUNNER_HOME}" "${f}" "600"
    fi
  done
}

run_config_with_pty() {
  local repo_url="$1"
  local name="$2"
  local labels="$3"
  local work_dir="$4"
  # Pass registration token exclusively through a controlled no-echo PTY prompt
  # so the token never appears in argv (/proc/<pid>/cmdline), environment, or logs.
  python3 -c '
import fcntl
import os
import pty
import re
import select
import signal
import sys
import termios
import time

runner_home, repo_url, name, labels, work_dir = sys.argv[1:6]
raw_token = sys.stdin.readline().rstrip("\r\n")
if not raw_token:
    sys.stderr.write("ERROR: registration token must be piped on stdin.\n")
    sys.exit(2)
token_bytes = raw_token.encode("utf-8")
del raw_token

cmd = [
    "./config.sh",
    "--replace",
    "--disableupdate",
    "--url", repo_url,
    "--name", name,
    "--labels", labels,
    "--work", work_dir,
]

master_fd, slave_fd = pty.openpty()
attrs = termios.tcgetattr(slave_fd)
attrs[3] &= ~termios.ECHO
termios.tcsetattr(slave_fd, termios.TCSANOW, attrs)

pid = os.fork()
if pid == 0:
    os.close(master_fd)
    os.setsid()
    fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
    os.dup2(slave_fd, 0)
    os.dup2(slave_fd, 1)
    os.dup2(slave_fd, 2)
    if slave_fd > 2:
        os.close(slave_fd)
    os.chdir(runner_home)
    os.umask(0o077)
    os.execv(cmd[0], cmd)

os.close(slave_fd)

token_sent = False
enter_count = 0
buf = b""
last_prompt_pos = 0
deadline = time.monotonic() + 180.0
token_prompt_re = re.compile(rb"(?:register|registration)\s+token\s*[?:]", re.I)
default_prompt_re = re.compile(rb"\[press\s+enter\s+for\b[^\]]*\]", re.I)

def emit(chunk, secret):
    if secret and secret in chunk:
        chunk = chunk.replace(secret, b"[REDACTED]")
    sys.stdout.buffer.write(chunk)
    sys.stdout.buffer.flush()

def drain():
    while True:
        r, _, _ = select.select([master_fd], [], [], 0.05)
        if not r:
            break
        try:
            chunk = os.read(master_fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        emit(chunk, token_bytes)

status = None
timed_out = False
try:
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            timed_out = True
            break
        r, _, _ = select.select([master_fd], [], [], min(0.25, remaining))
        if r:
            try:
                chunk = os.read(master_fd, 4096)
            except OSError:
                break
            if not chunk:
                break
            emit(chunk, token_bytes)
            buf += chunk
            if not token_sent and token_prompt_re.search(buf):
                os.write(master_fd, token_bytes + b"\n")
                token_sent = True
                last_prompt_pos = len(buf)
            elif token_sent and len(buf) > last_prompt_pos and default_prompt_re.search(buf[last_prompt_pos:]):
                if enter_count < 4:
                    os.write(master_fd, b"\n")
                    enter_count += 1
                    last_prompt_pos = len(buf)
        wp, st = os.waitpid(pid, os.WNOHANG)
        if wp == pid:
            drain()
            status = st
            break
    if timed_out:
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        _, status = os.waitpid(pid, 0)
        sys.stderr.write("ERROR: runner registration timed out.\n")
        sys.exit(124)
    if status is None:
        _, status = os.waitpid(pid, 0)
finally:
    token_bytes = b""
    try:
        os.close(master_fd)
    except OSError:
        pass

if not token_sent:
    sys.stderr.write("ERROR: runner config did not prompt for registration token.\n")
    sys.exit(1)
if os.WIFEXITED(status):
    sys.exit(os.WEXITSTATUS(status))
if os.WIFSIGNALED(status):
    sys.exit(128 + os.WTERMSIG(status))
sys.exit(1)
' "${RUNNER_HOME}" "${repo_url}" "${name}" "${labels}" "${work_dir}"
}

register_runner() {
  check_no_blender
  local repo_url=""
  local name="rtx5090-container"
  local labels="self-hosted,linux,x64,rtx5090"

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --url) require_opt_val "$1" "$#" "${2:-}"; repo_url="$2"; shift 2 ;;
      --name) require_opt_val "$1" "$#" "${2:-}"; name="$2"; shift 2 ;;
      --labels) require_opt_val "$1" "$#" "${2:-}"; labels="$2"; shift 2 ;;
      --state-dir) require_opt_val "$1" "$#" "${2:-}"; STATE_DIR="$2"; shift 2 ;;
      --work-dir) require_opt_val "$1" "$#" "${2:-}"; WORK_DIR="$2"; shift 2 ;;
      --runner-home) require_opt_val "$1" "$#" "${2:-}"; RUNNER_HOME="$2"; shift 2 ;;
      *)
        echo "ERROR: unknown option for --register: $1" >&2
        exit 2
        ;;
    esac
  done

  if [ -z "${repo_url}" ]; then
    echo "ERROR: --url <repo-url> is required for registration." >&2
    exit 2
  fi
  if [ -t 0 ]; then
    echo "ERROR: registration token must be piped on stdin." >&2
    exit 2
  fi

  acquire_state_lock
  mkdir -p "${WORK_DIR}"

  run_config_with_pty "${repo_url}" "${name}" "${labels}" "${WORK_DIR}" 9>&-
  write_runner_env
  save_state
  echo "Runner registered cleanly: name=${name} labels=${labels} disableupdate=true"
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
acquire_state_lock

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

./bin/Runner.Listener run 9>&- &
child_pid=$!
set +e
wait "${child_pid}"
rc=$?
set -e
save_state
exit "${rc}"
