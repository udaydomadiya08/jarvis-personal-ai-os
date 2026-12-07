# Project JARVIS — Zero-Cost Personal AI OS

A **₹0/month, zero-vendor-lock-in** Personal AI OS that connects your **laptop/desktop** (macOS, Windows, or Linux) to **any phone** (Android or iPhone) via a Mobile PWA, Voice STT/TTS, Telegram Bot, Cloudflare Worker 24/7 Cloud Relay, GitHub Actions Cloud Autopilot, and an Obsidian Markdown Second Brain.

## Architecture (Any Laptop + Any Phone)
- **Jarvis Hub (`jarvis-hub/`):** Node.js 22 backend + Mobile PWA (`✦ Live` voice mode, live screen/trackpad, approval-gated external actions, AI Brain with Gemini / Groq / OpenRouter / OmniRoute / local Ollama fallback).
- **24/7 Cloud Telegram Relay (`cloud-vps/cf-worker/`):** Free Cloudflare Worker (no credit card) forwarding Telegram commands to your laptop when awake, or answering via Cloud Gemini when asleep.
- **Second Brain (`second-brain/`):** Portable Obsidian Markdown vault (`~/JarvisVault`) with YouTube (`yt-dlp`), GitHub (`gh`), Chrome bookmarks, Apple Notes, WhatsApp, and ChatGPT export importers.
- **Proactive Task & Deadline Radar (`jarvis-hub/proactive_tasks.mjs`):** Classifies WhatsApp Personal vs Group & Gmail tasks, never auto-completes assignments without permission, and sends dynamic early reminders (`48h` / `24h` / `12h` / `6h` + dynamic `< 6h` intervals).
- **Mobile Launchers (`mobile/`):** Permanent GitHub Pages PWA launcher (`mobile/launcher/`) + Android Termux 24/7 `"Hey Jarvis"` daemon (`mobile/termux/`).
- **Optional VPS / Cloud (`cloud-vps/`):** Docker/Podman bundle for any Linux VPS (`setup-vps.sh`).

---

## Quick Setup (Any OS: macOS / Windows / Linux)

### 1. Prerequisites
- **Node.js 22+** (`node -v`)
- **Python 3.10+** (`python3 --version`)
- **Git** & **GitHub CLI (`gh`)** *(for Second Brain backup & GitHub Pages launcher)*
- Optional: `cloudflared` (free HTTPS tunnel), `ffmpeg` (Creative Studio), `yt-dlp` (YouTube transcripts), `tailscale` (private mesh).

### 2. Clone & Install
```bash
git clone https://github.com/udaydomadiya08/jarvis-personal-ai-os.git
cd jarvis-personal-ai-os
cd jarvis-hub && npm install && cd ..
node tests/test_jarvis_hub.mjs
```

### 3. Start Jarvis Hub
- **macOS (recommended auto-start on boot):**
  ```bash
  ./scripts/install_launchagents.sh
  ```
- **Windows / Linux (or manual start on any OS):**
  ```bash
  node jarvis-hub/server.mjs
  ```
  *(Optional Voice TTS/STT server: `python3 jarvis-hub/tts_server.py` on port `8788`.)*
- Your Hub API token is auto-generated at `~/.jarvis/hub-token` (`0600`). Open `http://127.0.0.1:8787` and paste your free **Gemini API Key** (`aistudio.google.com`), **Groq**, or **OpenRouter** key in the **Brain → AI Keys** tab.

---

## Connect Any Phone (Android or iPhone)

### Option A: Permanent GitHub Pages Launcher (Works Anywhere, Zero VPN)
1. Deploy `mobile/launcher/` to GitHub Pages (free).
2. Run a free Cloudflare Quick Tunnel (`cloudflared tunnel --url http://127.0.0.1:8787`) or `scripts/tunnel_daemon.mjs` syncing the URL to an unlisted GitHub Gist (`tunnel-url`).
3. Open your GitHub Pages launcher URL on **Android Chrome** or **iPhone Safari** with `?feed=https://gist.githubusercontent.com/<USER>/<GIST_ID>/raw/tunnel-url&token=<YOUR_HUB_TOKEN>` once → **Add to Home Screen**.

### Option B: Private Mesh via Tailscale (Any OS + Android/iPhone App)
1. Install Tailscale on your laptop & phone and sign into the same account.
2. Run `tailscale serve --bg 8787` on your laptop and open `https://<your-machine>.<tailnet>.ts.net/` on your phone.

### Option C: Android 24/7 Screen-OFF `"Hey Jarvis"` (Termux)
- Install **Termux** + **Termux:API** from F-Droid on Android and copy `mobile/termux/jarvis_daemon.py` (see `mobile/ANDROID_SETUP.md`).

---

## 24/7 Cloud Telegram Bot (Cloudflare Worker — ₹0, No Card)
1. Message `@BotFather` on Telegram → `/newbot` → copy your bot token and send `hi` once to your bot.
2. Deploy `cloud-vps/cf-worker/`:
   ```bash
   npx wrangler login
   npx wrangler deploy --config cloud-vps/cf-worker/wrangler.toml
   ```
3. Set Worker secrets (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `JARVIS_HUB_TOKEN`, `GEMINI_API_KEY`, `TELEGRAM_WEBHOOK_SECRET`, `JARVIS_GIST_ID`) via `wrangler secret put` and register Telegram `setWebhook` to `https://<your-worker>.workers.dev/webhook`.
4. *(Optional University/Secondary Gmail 24/7 Alerts)*: Paste `docs/nirma-apps-script.gs` into `script.google.com` with a 15-minute time-driven trigger.

---

## OS Compatibility Notes
- **macOS:** Full support out of the box (live screen/input, signed-in Chrome Apple Events, Apple Notes importer, WhatsApp Desktop SQLite triage, Mac power controls, `textutil` `.docx`).
- **Windows / Linux:** Hub, PWA, AI Brain, Playwright Chrome (`--remote-debugging-port=9222`), Cloudflare Worker, Telegram Bot, Second Brain, and GitHub Actions work identically. macOS-specific helpers (`osascript`, `screencapture`, `pmset`) can be swapped for native OS equivalents (`xdotool`/`powershell`) if needed.

## Security & Privacy
- **100% Self-Owned (Zero Central Server):** Data flows only between your own laptop, phone, and personal AI/cloud accounts — zero telemetry or third-party servers.
- **Keep Secrets Local:** Never commit `~/.jarvis/`, `.env`, `.wrangler/`, tokens, or personal data. All credentials live in `0600` files or encrypted Cloudflare/GitHub secrets.
- **Keep Backups Private:** Always set your `jarvis-vault-backup` repo to **Private** and your tunnel Gist to **Unlisted/Secret**; never share your `hub-token` or bot tokens.
- **Approval Gate (`F7`) & Path Guardrails:** External sends (Email/WhatsApp) and destructive power actions (`shutdown`, `restart`, `logout`, `force_quit`) require explicit approval; `~/.jarvis`, `~/.ssh`, and `.env` are blocked from AI file tools.
- **Personal Laptop Only:** Only enable Chrome `Allow JavaScript from Apple Events` and Screen Recording on your own personal laptop (never on shared/public computers). Use **Tailscale (`F4`)** for private-only access without a public tunnel URL.
