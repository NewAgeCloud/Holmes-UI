#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STATE_DIR="${HOME}/.holmes-ui"
LOG_DIR="${HOLMES_UI_LOG_DIR:-${STATE_DIR}/logs}"
HOLMES_DIR="${HOME}/.holmes"
HOLMES_REPO_DIR="${HOLMES_REPO_DIR:-${HOME}/holmesgpt}"
COPILOT_DIR="${HOME}/.config/litellm/github_copilot"
PYTHON_BIN="${PYTHON:-python3}"
export HOLMES_HOST="${HOLMES_HOST:-127.0.0.1}"
export HOLMES_PORT="${HOLMES_PORT:-5050}"
UI_HOST="${HOLMES_UI_HOST:-127.0.0.1}"
REQUESTED_UI_PORT="${HOLMES_UI_PORT:-${PORT:-}}"

find_ui_port() {
  "$PYTHON_BIN" - "$UI_HOST" "$REQUESTED_UI_PORT" <<'PY'
import socket
import sys

host = sys.argv[1]
requested = sys.argv[2]

if requested:
    try:
        port = int(requested)
    except ValueError:
        raise SystemExit(f"Invalid HOLMES_UI_PORT: {requested!r}")
    if not 1 <= port <= 65535:
        raise SystemExit(f"Invalid HOLMES_UI_PORT: {requested!r}")
    candidates = [port]
else:
    candidates = range(3000, 65536)

for port in candidates:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((host, port))
        except OSError:
            continue
        print(port)
        raise SystemExit(0)

if requested:
    raise SystemExit(f"Requested UI port {requested} is already in use.")
raise SystemExit("No available UI port found.")
PY
}

UI_PORT="$(find_ui_port)"
export HOLMES_UI_HOST="$UI_HOST"
export HOLMES_UI_PORT="$UI_PORT"

mkdir -p "$STATE_DIR" "$LOG_DIR" "$HOLMES_DIR" "$COPILOT_DIR"
chmod 700 "$STATE_DIR" "$COPILOT_DIR"

if [[ ! -f "$HOLMES_DIR/config.yaml" ]]; then
  cat > "$HOLMES_DIR/config.yaml" <<'YAML'
model: github_copilot/claude-sonnet-4.5
YAML
  chmod 600 "$HOLMES_DIR/config.yaml"
fi

if [[ ! -f "$HOLMES_DIR/model_list.yaml" ]]; then
  cat > "$HOLMES_DIR/model_list.yaml" <<'YAML'
github_copilot/claude-sonnet-4.5:
  model: github_copilot/claude-sonnet-4.5
  extra_headers:
    Editor-Version: "vscode/1.96.0"
    Editor-Plugin-Version: "copilot-chat/0.24.0"
    Copilot-Integration-Id: "vscode-chat"
    User-Agent: "GithubCopilot/1.155.0"
YAML
  chmod 600 "$HOLMES_DIR/model_list.yaml"
fi

if [[ ! -d "$ROOT_DIR/frontend/dist" || ! -f "$ROOT_DIR/frontend/dist/index.html" ]]; then
  printf 'Frontend build missing. Run `make all` from %s first.\n' "$ROOT_DIR" >&2
  exit 1
fi
if [[ -z "${HOLMES_SERVER_COMMAND:-}" && ! -f "$HOLMES_REPO_DIR/server.py" ]]; then
  printf 'Set HOLMES_REPO_DIR to a HolmesGPT checkout or provide HOLMES_SERVER_COMMAND.\n' >&2
  exit 1
fi
if ! "$PYTHON_BIN" -c 'import sys; raise SystemExit(sys.version_info < (3, 12))'; then
  printf 'Python 3.12 or newer is required.\n' >&2
  exit 1
fi

start_process() {
  local name="$1"
  shift
  nohup "$@" > >("$PYTHON_BIN" "$ROOT_DIR/scripts/rotate_log.py" "$LOG_DIR/${name}.log") 2>&1 &
  local pid=$!
  printf '%s\n' "$pid" > "$STATE_DIR/${name}.pid"
  printf '%s started (pid %s)\n' "$name" "$pid"
}

holmes_supervisor() {
  local child_pid=""
  local stopping=0
  trap 'stopping=1; if [[ -n "$child_pid" ]]; then kill "$child_pid" 2>/dev/null || true; fi' TERM INT
  while (( stopping == 0 )); do
    if [[ -n "${HOLMES_SERVER_COMMAND:-}" ]]; then
      bash -lc "exec $HOLMES_SERVER_COMMAND" > >("$PYTHON_BIN" "$ROOT_DIR/scripts/rotate_log.py" "$LOG_DIR/holmes.log") 2>&1 &
    else
      (cd "$HOLMES_REPO_DIR" && exec "$PYTHON_BIN" -u server.py) > >("$PYTHON_BIN" "$ROOT_DIR/scripts/rotate_log.py" "$LOG_DIR/holmes.log") 2>&1 &
    fi
    child_pid=$!
    printf '%s\n' "$child_pid" > "$STATE_DIR/holmes.pid"
    wait "$child_pid" || true
    child_pid=""
    rm -f "$STATE_DIR/holmes.pid"
    if (( stopping == 0 )); then
      sleep 2 &
      wait "$!" || true
    fi
  done
}

cleanup() {
  trap - EXIT INT TERM
  for pid in "${HOLMES_SUPERVISOR_PID:-}" "${API_PID:-}"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi
  done
  for pid in "${HOLMES_SUPERVISOR_PID:-}" "${API_PID:-}"; do
    if [[ -n "$pid" ]]; then wait "$pid" 2>/dev/null || true; fi
  done
  rm -f "$STATE_DIR/holmes.pid" "$STATE_DIR/holmes-supervisor.pid" "$STATE_DIR/api.pid" "$STATE_DIR/api.port"
}
trap cleanup EXIT
trap 'exit 0' INT TERM

holmes_supervisor > >("$PYTHON_BIN" "$ROOT_DIR/scripts/rotate_log.py" "$LOG_DIR/holmes-supervisor.log") 2>&1 &
HOLMES_SUPERVISOR_PID=$!
printf '%s\n' "$HOLMES_SUPERVISOR_PID" > "$STATE_DIR/holmes-supervisor.pid"

(
  cd "$ROOT_DIR/backend"
  export PYTHONPATH="$ROOT_DIR/backend${PYTHONPATH:+:$PYTHONPATH}"
  export HOLMES_PID_FILE="$STATE_DIR/holmes.pid"
  exec "$PYTHON_BIN" -m uvicorn app.main:app --host "$UI_HOST" --port "$UI_PORT" \
    > >("$PYTHON_BIN" "$ROOT_DIR/scripts/rotate_log.py" "$LOG_DIR/api.log") 2>&1
) &
API_PID=$!
printf '%s\n' "$API_PID" > "$STATE_DIR/api.pid"
printf '%s\n' "$UI_PORT" > "$STATE_DIR/api.port"
printf 'HolmesGPT Web UI available on http://%s:%s\n' "$UI_HOST" "$UI_PORT"
printf 'Logs: %s\n' "$LOG_DIR"

while kill -0 "$HOLMES_SUPERVISOR_PID" 2>/dev/null && kill -0 "$API_PID" 2>/dev/null; do
  sleep 2
done
printf 'A service exited; shutting down the managed services.\n' >&2
exit 1
