#!/usr/bin/env bash
# Hardened bootstrap script for Ubuntu/Debian Oracle Cloud Always Free VM.
# Keeps all agent/gateway ports bound to 127.0.0.1 and exposes only via Tailscale.

set -euo pipefail

echo "=== 1. System updates & UFW default-deny firewall ==="
sudo apt-get update
sudo apt-get install -y ufw curl git ca-certificates nodejs npm python3 podman podman-compose

sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw --force enable

echo "=== 2. Install Tailscale for private mesh ==="
curl -fsSL https://tailscale.com/install.sh | sh
echo "Run 'sudo tailscale up' after script completes to join your Mac + Samsung M35 mesh."

echo "=== 3. Install OpenClaw globally (loopback only) ==="
npm install -g openclaw
echo "Next steps:"
echo "  1) Copy .env secrets (never commit to git)"
echo "  2) Run: openclaw onboard && openclaw gateway start"
echo "  3) Run: podman-compose up -d"
echo "  4) Expose privately via: sudo tailscale serve --bg 8787"
