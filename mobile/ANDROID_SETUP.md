# Samsung Galaxy M35 — "Hey Jarvis / Bye Jarvis" (Screen-ON PWA + Screen-OFF Termux)

## 1. Screen-ON Gemini Live Mode + "Hey Jarvis / Bye Jarvis" (Android Chrome PWA)
1. Open the signed-in QR from `~/.jarvis/pair-phone.html` in **Google Chrome** (set **Settings → Apps → Choose default apps → Browser app → Chrome** first so links don't open in Samsung Internet).
2. In Chrome menu (`⋮`), tap **Add to Home screen** and **Allow Microphone**.
3. Tap **✦ Live** for continuous AI Brain + Fenrir voice replies + Screen Watch:
   - Tap **🌙 Standby ("Hey Jarvis")** (or say **"Bye Jarvis"**) to put Jarvis into Standby — it ignores normal room conversation until you say **"Hey Jarvis"**, then starts an active session until you say **"Bye Jarvis"**.
   - **Brain Tab → AI Brain API Keys:** Add your free **Google Gemini API Key** (`aistudio.google.com`) + optional **Groq** / **OpenRouter** keys so Jarvis uses full Cloud Vision + Multi-Step Tools instead of limited offline fallbacks.

## 2. True 24/7 Screen-OFF Listening on Samsung M35 (Termux + Termux:API)
Because Android suspends Chrome tabs shortly after pressing the power button, use **Termux + Termux:API** (from F-Droid) to hold a native Android `termux-wake-lock` microphone foreground service even when your phone screen is **OFF**:
1. Install **Termux** and **Termux:API** from F-Droid (same source, not mixed with Play Store).
2. On Samsung M35: **Settings → Apps → Termux & Termux:API → Permissions → Microphone (Allow)** and **Battery → Unrestricted**.
3. Copy `mobile/termux/jarvis_daemon.py` and `mobile/termux/setup_termux.sh` into Termux (or download via your hub), then run:
   ```bash
   bash setup_termux.sh
   source ~/.jarvis-phone.env
   python3 jarvis_daemon.py
   ```
4. Turn your phone screen OFF — it keeps listening continuously for **"Hey Jarvis"**, executes tasks via your Mac AI Brain, speaks replies through your speaker/earbuds, and returns to Standby when you say **"Bye Jarvis"**.

## 3. Keep Bixby Intact (Jarvis as Add-On)
- **Bixby stays untouched** — do not disable or replace Bixby or the Side button default assistant.
- **JARVIS** runs purely as an independent add-on via **Termux** (`"Hey Jarvis"` ↔ `"Bye Jarvis"` even with screen OFF) and **Chrome PWA** (`✦ Live` / screen control).
