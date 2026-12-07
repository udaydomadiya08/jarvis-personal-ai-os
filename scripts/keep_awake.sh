#!/usr/bin/env zsh
# Safe always-awake helper for Project JARVIS Mac host.
# Keeps a plugged-in Mac awake without modifying system power defaults permanently.

set -euo pipefail

STATE_DIR="${HOME}/.jarvis"
PID_FILE="${STATE_DIR}/caffeinate.pid"
LOG_FILE="${STATE_DIR}/caffeinate.log"

mkdir -p "${STATE_DIR}"

is_running() {
  if [[ ! -f "${PID_FILE}" ]]; then
    return 1
  fi
  local pid
  pid="$(cat "${PID_FILE}" 2>/dev/null || true)"
  if [[ -n "${pid}" ]] && kill -0 "${pid}" 2>/dev/null; then
    return 0
  fi
  return 1
}

cmd_start() {
  if is_running; then
    echo "jarvis keep-awake already running (pid $(cat "${PID_FILE}"))"
    return 0
  fi
  # -i prevents idle sleep, -s prevents system sleep while on AC power
  nohup /usr/bin/caffeinate -i -s >"${LOG_FILE}" 2>&1 &
  local pid=$!
  echo "${pid}" >"${PID_FILE}"
  echo "jarvis keep-awake started (pid ${pid})"
}

cmd_stop() {
  if ! is_running; then
    rm -f "${PID_FILE}"
    echo "jarvis keep-awake is not running"
    return 0
  fi
  local pid
  pid="$(cat "${PID_FILE}")"
  kill -TERM "${pid}"
  rm -f "${PID_FILE}"
  echo "jarvis keep-awake stopped (pid ${pid})"
}

cmd_status() {
  if is_running; then
    echo "running (pid $(cat "${PID_FILE}"))"
  else
    echo "stopped"
  fi
  echo "--- power settings (pmset -g) ---"
  /usr/bin/pmset -g | grep -E "sleep|displaysleep|womp|powernap" || true
}

case "${1:-status}" in
  start) cmd_start ;;
  stop) cmd_stop ;;
  status) cmd_status ;;
  *)
    echo "Usage: $0 {start|stop|status}"
    exit 1
    ;;
esac
