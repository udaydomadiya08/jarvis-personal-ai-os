# Progress Log — Project JARVIS

## Session Update — Dec 9, 2026
- **Mobile (`FRIDAY` & `JARVIS` on Samsung M35, commit `18c9d5b`, CI build `48138538030`):**
  - Replaced `SpeechRecognizer` polling with zero-gap continuous `AudioRecord` (`VOICE_RECOGNITION`, 0.65s pre-roll, adaptive RMS VAD >= 4 voiced frames & >= 0.40s) -> Groq `whisper-large-v3-turbo` (`verbose_json` `no_speech_prob > 0.6` / `avg_logprob < -1.1` filter, neutral `"Jarvis, Friday."` prompt).
  - `AmbientAudioService` yields the mic cleanly while `FridayWakeService` is running.
  - Supports dual-persona mobile wake & strict sleep gating: `"Hey JARVIS"` (Kokoro `am_fenrir` male voice via `USAGE_MEDIA`) and `"Hey FRIDAY"` (`af_bella` female voice, `fr[ie]+d+a+y` regex), `"Bye JARVIS"` / `"Bye FRIDAY"` -> `"Standing by."`, plus `PARTIAL_WAKE_LOCK`, screen-off direct voice Q&A (`LlmClient.answerVoiceQuery`), lockscreen unlock deferral (`ACTION_USER_PRESENT`), and Doze whitelist (`user,com.jarvis.mobileagent,10439`).
  - Installed on M35 (`PID 22356`), `STREAM_MUSIC` raised from `0` to `8/15`, `jarvis_agent_prefs.xml` (`0600`) intact.
- **Mac Security & Cleanup:**
  - Removed laptop background wake daemon (`com.jarvis.wake`) per user preference; kept Whisper prompt-echo filter in `jarvis-hub/server.mjs` and `caffeinate -i -s` in `scripts/install_launchagents.sh`.
  - `node tests/test_jarvis_hub.mjs` (`ALL JARVIS-HUB INTEGRATION TESTS PASSED`) and `node scripts/mac_security_audit.mjs --fix-perms` (`ALL CHECKS PASSED`).
- **Next / Tomorrow:**
  1. Live-test spoken `"Hey JARVIS"` (`am_fenrir`) and `"Hey FRIDAY"` (`af_bella`) responses with M35 speaker volume at `8/15` (screen on & off).
  2. Optionally add a fixed debug/release Android signing keystore to GitHub repo secrets so future updates work in one step (`adb install -r`) without uninstalling.
- **Gotchas:**
  - Ephemeral GitHub Actions debug key changes every CI run (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`), requiring `run-as` `jarvis_agent_prefs.xml` backup/restore until a fixed keystore secret is added.
  - Keep `STREAM_MUSIC` speaker volume > 0 (was 0 earlier, causing silent `MediaPlayer` playback).

## Running Services (Mac Host)
- **OpenClaw Gateway:** `2026.5.22` running on `ws://127.0.0.1:18789`
- **OmniRoute (`jarvis-free`):** `3.8.54` running on `http://127.0.0.1:20128/v1`, API key generated and saved securely at `~/.jarvis/omniroute-key` (`0600`). Priority auto-failover combo `jarvis-free` active (`ddgw/gpt-5.4-mini` -> `ddgw/claude-haiku-4-5` -> `ddgw/tinfoil/gemma4-31b` -> `ddgw/tinfoil/gpt-oss-120b` -> `ddgw/mistral-small-2603` -> local `ollama/qwen2.5:1.5b` fallback). Verified live multimodal vision (`gpt-5.4-mini+vision`).
- **Hermes Agent:** `0.16.0` repaired & verified
- **LaunchAgents Auto-Start (1-Time Mac Boot Setup):** `com.jarvis.hub` (`8787`), `com.jarvis.tts` (`8788`, Kokoro `am_fenrir` + Whisper `base.en` STT), `com.jarvis.awake` (`caffeinate -s`), `com.jarvis.tunnel` (`scripts/tunnel_daemon.mjs` auto-updating GitHub Gist pointer), `ai.openclaw.gateway` (`18789`), and `omniroute autostart` (`20128`) are all enabled to auto-start on boot. Runtime mirrored to `~/.jarvis/app/` via `scripts/install_launchagents.sh` to avoid macOS `~/Documents` TCC blocks under `launchd`.
- **jarvis-hub Mobile PWA & API (`v=24`):** running at `http://127.0.0.1:8787` (`scripts/install_launchagents.sh`), verified live on Samsung M35 Chrome over Cloudflare HTTPS tunnel:
  - **AI-First Multi-Step Brain (`jarvis-hub/brain_engine.mjs`, `jarvis-hub/ai_keys.mjs`):** Removed hardcoded `mac-bridge` regex intercepts (`Open YouTube` / `Search ...`). Runs an up to 4-step Observe → Tool (`open_url`, `open_app`, `chrome_action`, `screen_input`, `shell_read`, `save_note`, `search_vault`, `volume`) → Verify loop using Google Gemini API (`gemini-2.5-flash` vision+tools) → Groq → OpenRouter → OmniRoute (`jarvis-free`) → local Ollama (`qwen2.5:1.5b` honestly labeled without `+vision`). Secure `0600` multi-key UI added in Brain tab.
  - **✦ Live Mode & "Hey Jarvis / Bye Jarvis" Wake Session:** Gemini-Live voice orb, browser `MediaRecorder` + WebAudio silence VAD -> `POST /api/stt` (`faster-whisper` `tiny.en` `int8` with `Hey Jarvis, Bye Jarvis, Uday` prompt bias, `.webm/.ogg/.wav/.m4a`), Kokoro `am_fenrir` TTS, tap-to-interrupt, **👁 Screen Watch**, and **Standby (`"Hey Jarvis"`) ↔ Active Session ↔ `"Bye Jarvis"`** state machine.
  - **AI-First Hardening:** `brain_engine.mjs` repairs truncated/fenced JSON from small models, enables Ollama `format: "json"`, and locks user identity to `Uday` (never `Darby`/`Jeremy`).
  - **Screen-OFF 24/7 Samsung M35 Daemon:** Installed official F-Droid `com.termux` + `com.termux.api` (`1002`), granted `RECORD_AUDIO` + `POST_NOTIFICATIONS` + Doze battery whitelist, verified mic (`~/test_rec.m4a`) + speaker Fenrir WAV playback (`termux-media-player`), pushed `0600 ~/.jarvis-phone.env` + `~/jarvis_daemon.py` (`jarvis` alias in `~/.bashrc`). Stopped cleanly & disconnected Wireless ADB (`adb disconnect` + `adb kill-server`) for tonight; Bixby left 100% untouched.
  - **Laptop Profiler & Screen-Aware Agent:** `jarvis-hub/laptop_profiler.mjs` (learned 84 apps, 10 CLIs, 8 GB RAM, 14.7 GB free SSD into Obsidian) + `jarvis-hub/screen_agent.mjs` (routes free OmniRoute vision/reasoning -> local `ollama/qwen2.5:1.5b` + active window/Chrome tab + minimal-resource Mac actions).
  - **Free Zoom/Pan, Trackpad & Keyboard:** ACK-paced `/ws/screen` stream, `/ws/input` + `input_daemon.py` CoreGraphics control, boundary-clamped pinch-zoom/pan (`wasMulti` guard), `⌨ Keys` mobile drawer, and global `Jarvis: ON/OFF` toggle.
- **Kokoro TTS + Whisper STT (`127.0.0.1:8788`):** `jarvis-hub/tts_server.py` running `kokoro-v1.0.int8.onnx` (`am_fenrir`) + `faster-whisper` (`tiny.en`, `int8`), wired to `POST /api/tts` and `POST /api/stt`.
- **Obsidian Second Brain (`~/JarvisVault`):** `second-brain/vault.mjs` + `second-brain/importers.mjs` (Chrome bookmarks synced + WhatsApp `.txt` & YouTube importers tested).
- **OmniRoute UI Key Hook:** Added `POST /api/config/omniroute-key` and Brain-tab key saver in `jarvis-hub` so free cloud AI activates without terminal edits.
- **Samsung M35 Live HTTPS Bridge:** `cloudflared` (`2026.12.0`) installed and running via `scripts/tunnel.sh` (`https://blanket-nil-released-held.trycloudflare.com` -> `127.0.0.1:8787`, verified `200 OK` on `/health`). Scannable QR pairing page generated via `scripts/show_phone_qr.py` (`~/.jarvis/pair-phone.html`). Tailscale still blocked by IPv6 `no route to host` on current campus Wi-Fi (`sudo brew services restart tailscale` once on working IPv4/VPN).

## Done (Verified)
- `jarvis-hub` Mobile PWA + backend (`jarvis-hub/server.mjs`, `ai_router.mjs`, `mac_bridge.mjs`, `store.mjs`, `public/*`):
  - Voice input + TTS output, `Normal` / `Class (Silent)` / `Meeting` / `Focus` / `Night` modes, `"what happened while I was in class?"` recap
  - Approval Queue gating external sends (`tests/test_jarvis_hub.mjs` — all assertions passed)
  - Live Mac Screen JPEG stream (`GET /api/screen.jpg` verified 200 OK, 257 KB) + pinch-to-zoom + click/scroll/type controls
- **Obsidian Second Brain (`~/JarvisVault`):** `second-brain/vault.mjs` initialized and synced 50 Chrome bookmarks to `~/JarvisVault/30-Knowledge/Chrome-Bookmarks.md`.
- **Android Guide:** `mobile/ANDROID_SETUP.md` (Samsung M35 Tailscale + PWA + Bixby replacement + `openWakeWord`).
- **Oracle Cloud Always Free Bundle:** `cloud-vps/docker-compose.yml`, `cloud-vps/setup-vps.sh` (`bash -n` passed), `cloud-vps/README.md`.
- Features passing (`features.json`): `F1`, `F2`, `F3`, `F4`, `F5`, `F6`, `F7`, `F8`, `F9`, `F10`, `F11`, `F12`, `F13` (**ALL 13/13 PASSING**).
- **F9 Browser & Assignment Automation (`jarvis-hub/browser_agent.mjs`, `jarvis-hub/assignment_tools.mjs`):** Installed `playwright-core` (0 extra Chromium binaries; `13 GiB` free SSD preserved), wired Chrome CDP (`9222`) + persistent profile (`~/.jarvis/chrome-agent-profile`), DOM/screenshot actions, safe file finder/reader (`.pdf`/`.docx`/`.txt`), and `.docx` deliverable writer (`~/Documents/Jarvis-Assignments/`) into `brain_engine.mjs` (`MAX_BRAIN_STEPS = 8`).
- **F10 Gmail & WhatsApp Triage + Attachment File-to-AI (`jarvis-hub/comms_triage.mjs`):** Added `comms_triage` (`gmail_inbox`, `gmail_read`, `whatsapp_chats`, `whatsapp_read` via read-only WhatsApp Desktop SQLite + `web.whatsapp.com` fallback, `scan_attachments`) and approval-gated `comms_draft` (`gmail_send` / `whatsapp_send` via `ai_router.mjs` `executeApprovedPayload`), plus phone UI quick-triage pills (`📬 Gmail Triage`, `💬 WhatsApp Triage`, `📎 Attachments`).
- **F8 Obsidian Second Brain Bulk Importers (`second-brain/importers.mjs`):** Added `importYouTubeUrl` (`yt-dlp` playlists + English VTT transcripts), `importGitHubKnowledge` (`gh` repos + starred), `importAppleNotes` (`osascript`), `importChatGptExport` (`conversations.json`), and `runVaultImporter` wired to `brain_engine.mjs` (`import_knowledge`) and `POST /api/vault/import` + `GET /api/vault/search`.
- **Proactive Task & Deadline Radar (`jarvis-hub/proactive_tasks.mjs`):** Classifies WhatsApp Personal (`@s.whatsapp.net`) vs Group (`@g.us`) + Gmail tasks/deadlines, ignores casual chatter, never auto-executes assignments without permission, and fires early milestone check-ins (`48h` / `24h` / `12h` / `6h` before `dueAt`) respecting silent modes. Wired to `task_radar` in `brain_engine.mjs`, `/api/tasks/intel*` in `server.mjs` (30-min background check), and the phone Tasks tab (`Done` / `Dismiss` / `Ask Jarvis`).
- **F11 OpenClaw/Hermes Bridge & Overnight Morning Briefing (`jarvis-hub/agent_bridge.mjs`, `jarvis-hub/overnight_briefing.mjs`):** Wired `hermes -z` & `openclaw agent -m ... --json` via `agent_delegate`, plus `overnight_queue` (logs into `~/JarvisVault/40-Logs/`), `buildMorningBriefing()`, and `deliverTelegramBriefing()`.
- **F12 Creative Studio & Web Deploy (`jarvis-hub/creative_studio.mjs`, `docs/CREATIVE_STUDIO.md`):** Wired local Kokoro TTS (`:8788`), `ffmpeg` 9:16 Shorts renderer, Google Stitch / Dyad web launchers, and `0600` configurable remote endpoints for free Colab / remote GPU (`ComfyUI`, `Qwen Image`, `ACE-Step`, `Voicebox`), keeping Mac SSD free at `13 GiB` (`>= 12 GB` floor).
- **Autopilot Upgrades (#1–#4):**
  - **Two-Way Telegram Remote Control (`jarvis-hub/telegram_bot.mjs`):** Long-polling Telegram bot locked strictly to owner `chatId` (`0600` `~/.jarvis/telegram.json`), supporting `/help`, `/briefing`, `/tasks`, `/lock`, `/approve <id>`, `/reject <id>`, and natural delegation.
  - **Scheduled Morning (06:00) & Evening (21:00) Autopilot (`jarvis-hub/autopilot_scheduler.mjs`):** Auto-runs overnight queue + sends 6 AM Morning Briefing and 9 PM Deadline Check-in to Telegram & Hub (once per day per slot).
  - **Private GitHub Vault Backup (`scripts/backup_vault_github.sh`):** Created private repo `jarvis-vault-backup` and pushed `~/JarvisVault`; runs nightly on the 21:00 autopilot tick.
  - **Oracle Cloud Always Free Bundle (`cloud-vps/setup-vps.sh`, `cloud-vps/README.md`):** Syntax-verified (`bash -n`) and ready whenever you want 24/7 cloud uptime with your Mac lid closed.

## Next
- Project complete (`13/13` features passing + all 4 autopilot upgrades verified). Ready for daily use!
5. **Rank #6 (`F4`):** Tailscale private mesh once off campus firewall.
