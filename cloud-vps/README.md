# Oracle Cloud Always Free — 24/7 Cloud Brain Bundle

This bundle runs your always-on **OpenClaw + OmniRoute + n8n + jarvis-hub** stack on an Oracle Cloud Always Free Linux VM (ARM Ampere A1 or AMD Micro) at **₹0/month**, so scheduled overnight tasks, Telegram alerts, and Obsidian Git backups run even when your MacBook is turned off.

## Security Rules (Non-Negotiable)
- **Never** open port `18789` (OpenClaw), `20128` (OmniRoute), `5678` (n8n), or `8787` (`jarvis-hub`) in Oracle Cloud Security Lists / VCN or UFW.
- All services bind strictly to `127.0.0.1`.
- Reach them privately from your **Samsung M35** and **Mac** exclusively over **Tailscale** (`sudo tailscale serve --bg 8787`) or SSH tunnel.
- Never commit `.env` files, API keys, or `~/.openclaw` credentials.

## Quick Setup on Fresh Ubuntu VM
1. Provision an Oracle Cloud Always Free VM (keep Oracle VCN ingress restricted to SSH `22` from your IP or Tailscale only).
2. Copy `cloud-vps/` to the VM and run `chmod +x setup-vps.sh && ./setup-vps.sh`.
3. Create `.env` alongside `docker-compose.yml` with strong values for `OMNIROUTE_INITIAL_PASSWORD` and `OMNIROUTE_STORAGE_KEY`.
4. Run `podman-compose up -d` (or `docker compose up -d`).
5. Run `sudo tailscale up` and `sudo tailscale serve --bg 8787` so your Samsung M35 reaches your Cloud Jarvis cleanly over HTTPS inside your Tailnet.
