#!/usr/bin/env zsh
# Syncs jarvis-hub & second-brain into ~/.jarvis/app/ (outside ~/Documents TCC)
# and bootstraps macOS LaunchAgents so Jarvis auto-starts on every boot.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="${HOME}/.jarvis/app"
LA_DIR="${HOME}/Library/LaunchAgents"
UID_NUM="$(id -u)"

mkdir -p "${APP_DIR}" "${APP_DIR}/scripts" "${LA_DIR}"
rm -rf "${APP_DIR}/jarvis-hub" "${APP_DIR}/second-brain"
cp -R "${ROOT_DIR}/jarvis-hub" "${APP_DIR}/jarvis-hub"
cp -R "${ROOT_DIR}/second-brain" "${APP_DIR}/second-brain"
cp "${ROOT_DIR}/scripts/tunnel_daemon.mjs" "${APP_DIR}/scripts/tunnel_daemon.mjs"
cp "${ROOT_DIR}/scripts/mac_security_audit.mjs" "${APP_DIR}/scripts/mac_security_audit.mjs"

NODE_BIN="$(command -v node || echo /opt/homebrew/bin/node)"
cat > "${LA_DIR}/com.jarvis.awake.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.jarvis.awake</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string>
    <string>-i</string>
    <string>-s</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
EOF

cat > "${LA_DIR}/com.jarvis.tunnel.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.jarvis.tunnel</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${APP_DIR}/scripts/tunnel_daemon.mjs</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${HOME}/.jarvis/tunnel.log</string>
  <key>StandardErrorPath</key><string>${HOME}/.jarvis/tunnel.log</string>
</dict>
</plist>
EOF

for label in com.jarvis.tts com.jarvis.hub com.jarvis.awake com.jarvis.tunnel; do
  launchctl bootout "gui/${UID_NUM}" "${LA_DIR}/${label}.plist" 2>/dev/null || true
  launchctl bootstrap "gui/${UID_NUM}" "${LA_DIR}/${label}.plist"
done

echo "Synced runtime to ${APP_DIR} and bootstrapped LaunchAgents (tts, hub, awake, tunnel)."
