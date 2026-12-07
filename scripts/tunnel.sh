#!/usr/bin/env zsh
# Manages an optional Cloudflare Quick Tunnel to http://127.0.0.1:8787
# so Samsung M35 gets instant HTTPS (required for Android Chrome mic/voice).
# All /api/* routes remain strictly protected by ~/.jarvis/hub-token.

set -euo pipefail

STATE_DIR="${HOME}/.jarvis"
PID_FILE="${STATE_DIR}/tunnel.pid"
LOG_FILE="${STATE_DIR}/tunnel.log"
URL_FILE="${STATE_DIR}/tunnel-url"

mkdir -p "${STATE_DIR}"

pid_running() {
  [[ -f "${PID_FILE}" ]] || return 1
  local pid
  pid="$(cat "${PID_FILE}" 2>/dev/null || true)"
  [[ -n "${pid}" ]] && kill -0 "${pid}" 2>/dev/null
}

cmd_start() {
  if pid_running; then
    echo "tunnel already running (pid $(cat "${PID_FILE}"))"
    [[ -f "${URL_FILE}" ]] && cat "${URL_FILE}"
    return 0
  fi
  rm -f "${LOG_FILE}" "${URL_FILE}"
  nohup /opt/homebrew/bin/cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8787 >"${LOG_FILE}" 2>&1 &
  local pid=$!
  echo "${pid}" >"${PID_FILE}"

  local url=""
  for _ in {1..30}; do
    url="$(grep -Eo 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' "${LOG_FILE}" 2>/dev/null | head -n 1 || true)"
    if [[ -n "${url}" ]]; then
      echo "${url}" >"${URL_FILE}"
      echo "${url}"
      return 0
    fi
    sleep 0.5
  done
  echo "tunnel started (pid ${pid}) but URL not ready yet; check ${LOG_FILE}"
  return 1
}

cmd_stop() {
  if ! pid_running; then
    rm -f "${PID_FILE}" "${URL_FILE}"
    echo "tunnel is not running"
    return 0
  fi
  local pid
  pid="$(cat "${PID_FILE}")"
  kill -TERM "${pid}"
  rm -f "${PID_FILE}" "${URL_FILE}"
  echo "tunnel stopped (pid ${pid})"
}

cmd_status() {
  if pid_running; then
    echo "running (pid $(cat "${PID_FILE}"))"
    [[ -f "${URL_FILE}" ]] && cat "${URL_FILE}"
  else
    echo "stopped"
  fi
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
