#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

echo "=== JARVIS Screen-OFF Listener Setup for Samsung M35 (Termux) ==="
pkg update -y
pkg install -y python termux-api

echo ""
echo "Now make sure you grant Termux + Termux:API Microphone & Unrestricted Battery in Android Settings."
echo "Paste your Mac Jarvis Hub HTTPS URL (e.g. https://xxxx.trycloudflare.com):"
read -r JARVIS_HUB_URL
echo "Paste your ~/.jarvis/hub-token (hidden input):"
read -rs JARVIS_HUB_TOKEN
echo ""

cat > ~/.jarvis-phone.env <<EOF
export JARVIS_HUB_URL="${JARVIS_HUB_URL}"
export JARVIS_HUB_TOKEN="${JARVIS_HUB_TOKEN}"
EOF
chmod 600 ~/.jarvis-phone.env

echo "Saved! Start anytime (works even with screen OFF) by running:"
echo "  source ~/.jarvis-phone.env && python3 jarvis_daemon.py"
