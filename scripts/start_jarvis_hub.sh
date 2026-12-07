#!/usr/bin/env zsh
# Start/stop/status helper for jarvis-hub Mobile PWA + Kokoro TTS (am_fenrir).
# Binds to 127.0.0.1 by default (override JARVIS_HUB_HOST for Tailscale IP).

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
STATE_DIR="${HOME}/.jarvis"
PID_FILE="${STATE_DIR}/jarvis-hub.pid"
LOG_FILE="${STATE_DIR}/jarvis-hub.log"
TTS_PID_FILE="${STATE_DIR}/jarvis-tts.pid"
TTS_LOG_FILE="${STATE_DIR}/jarvis-tts.log"
TTS_PYTHON="${STATE_DIR}/tts-venv/bin/python"

mkdir -p "${STATE_DIR}"

pid_running() {
  local pf="$1"
  [[ -f "${pf}" ]] || return 1
  local pid
  pid="$(cat "${pf}" 2>/dev/null || true)"
  [[ -n "${pid}" ]] && kill -0 "${pid}" 2>/dev/null
}

start_tts() {
  if [[ ! -x "${TTS_PYTHON}" ]]; then
    echo "jarvis-tts skipped (tts-venv not installed)"
    return 0
  fi
  if pid_running "${TTS_PID_FILE}"; then
    echo "jarvis-tts already running (pid $(cat "${TTS_PID_FILE}"))"
    return 0
  fi
  nohup "${TTS_PYTHON}" "${ROOT_DIR}/jarvis-hub/tts_server.py" >"${TTS_LOG_FILE}" 2>&1 &
  local tpid=$!
  echo "${tpid}" >"${TTS_PID_FILE}"
  sleep 1
  if kill -0 "${tpid}" 2>/dev/null; then
    echo "jarvis-tts (Kokoro am_fenrir) started (pid ${tpid}) at http://127.0.0.1:8788"
  else
    echo "jarvis-tts failed to start; see ${TTS_LOG_FILE}"
  fi
}

cmd_start() {
  start_tts
  if pid_running "${PID_FILE}"; then
    echo "jarvis-hub already running (pid $(cat "${PID_FILE}"))"
    return 0
  fi
  nohup /Users/uday/.local/bin/node "${ROOT_DIR}/jarvis-hub/server.mjs" >"${LOG_FILE}" 2>&1 &
  local pid=$!
  echo "${pid}" >"${PID_FILE}"
  sleep 1
  if kill -0 "${pid}" 2>/dev/null; then
    echo "jarvis-hub started (pid ${pid}) at http://${JARVIS_HUB_HOST:-127.0.0.1}:${JARVIS_HUB_PORT:-8787}"
    echo "token file: ${STATE_DIR}/hub-token"
  else
    echo "jarvis-hub failed to start; see ${LOG_FILE}"
    return 1
  fi
}

stop_one() {
  local name="$1"
  local pf="$2"
  if ! pid_running "${pf}"; then
    rm -f "${pf}"
    echo "${name} is not running"
    return 0
  fi
  local pid
  pid="$(cat "${pf}")"
  kill -TERM "${pid}"
  rm -f "${pf}"
  echo "${name} stopped (pid ${pid})"
}

cmd_stop() {
  stop_one "jarvis-hub" "${PID_FILE}"
  stop_one "jarvis-tts" "${TTS_PID_FILE}"
}

cmd_status() {
  if pid_running "${PID_FILE}"; then
    echo "jarvis-hub: running (pid $(cat "${PID_FILE}"))"
  else
    echo "jarvis-hub: stopped"
  fi
  if pid_running "${TTS_PID_FILE}"; then
    echo "jarvis-tts (Kokoro am_fenrir): running (pid $(cat "${TTS_PID_FILE}"))"
  else
    echo "jarvis-tts: stopped"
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
