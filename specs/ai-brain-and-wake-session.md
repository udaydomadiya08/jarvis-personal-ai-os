# Spec: AI-First Multi-Step Brain & "Hey Jarvis / Bye Jarvis" Wake Session

## 1. Problem & Goal
Previously, `jarvis-hub/ai_router.mjs` intercepted common phrases (`"open youtube"`, `"search ..."`, `"open <app>"`) via hardcoded `mac-bridge` regexes before any AI model saw them, causing bugs like `"Open YouTube."` searching for `"."` and `"Search for Song Despacito."` opening Google Search instead of controlling YouTube on screen. Meanwhile, OmniRoute `ddgw/*` hit frequent `429` rate limits, falling back silently to 1.5B text-only Ollama (`qwen2.5:1.5b`) while falsely labeling responses `+vision`.

**Goal:**
1. Replace regex-first execution with an **AI-First Multi-Step Brain** powered by real AI API keys (Google Gemini free tier, Groq, OpenRouter, or OmniRoute + local Ollama offline fallback) using an **Observe → Think → Tool/Action → Verify** loop with real tools (Vision screenshots, Chrome tab/JS inspection, CoreGraphics input, AppleScript, safe read/inspect shell commands, Obsidian Second Brain, Approval Queue).
2. Add a continuous **`"Hey Jarvis"` (start active session) ↔ `"Bye Jarvis"` (return to standby)** wake-word state machine in the `jarvis-hub` PWA (Screen ON with WakeLock) **plus** a zero-Mac-disk **Termux + Termux:API** background daemon (`mobile/termux/`) for true **phone-screen-OFF 24/7 listening** on Samsung Galaxy M35.

## 2. Scope
- `jarvis-hub/ai_keys.mjs`: Secure `0600` local store (`~/.jarvis/ai-keys.json`) + provider resolution (`gemini`, `groq`, `openrouter`, `omniroute`, `ollama`) with masked status API (never leaking secrets to logs/UI).
- `jarvis-hub/brain_engine.mjs`: Multi-step tool-calling / JSON-plan agent loop (up to 5 steps per turn) with live screen observation, Chrome control, CoreGraphics click/type/scroll, app/URL launch, safe OS inspection, and post-action verification.
- `jarvis-hub/ai_router.mjs`: Route requests directly to `brain_engine.mjs` (keep only explicit safety approval gate & direct `"approve <id>"` / mode pill overrides; remove greedy `mac-bridge` regex hijacking).
- `jarvis-hub/server.mjs` + `jarvis-hub/public/*`:
  - Brain tab UI to save/test **Google Gemini / Groq / OpenRouter / OmniRoute** API keys (shows connected status & working model, never displays saved keys back).
  - Live Overlay & Wake Session state machine (`Standby: Listening for "Hey Jarvis"` ↔ `Session Active` until `"Bye Jarvis"`).
- `mobile/termux/`: Screen-OFF Samsung M35 24/7 background wake/session daemon (`jarvis_daemon.py` + `setup_termux.sh`) + updated `mobile/ANDROID_SETUP.md`.

## 3. Out of Scope
- Installing Android Studio / Android SDK locally on Mac (13 GiB free vs 12 GiB disk safety floor).
- Unapproved external sends (WhatsApp/Email sends, deletes remain gated in `approvals`).

## 4. Testable Done Criteria (Pass/Fail)
- [x] **DC1:** Prompt `"Open YouTube"` and `"Search for Song Despacito"` are NOT hijacked by `mac-bridge` regexes; they reach the AI Brain, receive Mac state/profile, and never output `Searching for "."` or hijack into Google Search when YouTube is active.
- [x] **DC2:** `ai_keys.mjs` stores provider keys in `~/.jarvis/ai-keys.json` (`0600`), exposes `GET /api/config/ai-keys` returning ONLY booleans/masked metadata (`hasGemini`, `hasGroq`, etc., zero secret strings), and `POST /api/config/ai-keys` persists valid updates.
- [x] **DC3:** `brain_engine.mjs` supports multi-step Observe → Act → Verify (`stepLog`) with Vision + Chrome/Mac/SecondBrain tools, gracefully falling back `Gemini -> Groq -> OpenRouter -> OmniRoute -> Ollama` and NEVER tagging text-only Ollama as `+vision`.
- [x] **DC4:** Live PWA exposes **Standby (`Hey Jarvis`)** ↔ **Session Active** ↔ **`Bye Jarvis`** flow in `app.js` / `index.html`: in Standby, non-wake speech never calls `/api/chat`; hearing `"Hey Jarvis"` starts active session; hearing `"Bye Jarvis"` / `"Go to sleep"` returns to Standby.
- [x] **DC5:** `mobile/termux/jarvis_daemon.py` passes syntax check (`py_compile`) + unit/state-machine verification for `Hey Jarvis` / `Bye Jarvis` wake transitions and documents exact Samsung M35 Screen-OFF steps.
- [x] **DC6:** All tests in `tests/test_jarvis_hub.mjs` pass after final edit, LaunchAgents re-sync cleanly via `./scripts/install_launchagents.sh`, and live endpoints (`/health`, `/api/config/ai-keys`, `/api/chat` via tunnel) return HTTP 200.

## 5. Ordered Implementation Tasks
1. **Task 1:** Create `jarvis-hub/ai_keys.mjs` + wire `/api/config/ai-keys` (GET masked status, POST save) in `jarvis-hub/server.mjs`.
2. **Task 2:** Build `jarvis-hub/brain_engine.mjs` (multi-provider Vision + Tool Calling + 5-step Observe→Act→Verify Mac agent loop) and wire it into `jarvis-hub/ai_router.mjs` (removing `mac-bridge` regex hijacking).
3. **Task 3:** Update `jarvis-hub/public/index.html` & `jarvis-hub/public/app.js` (`v=24`) with Brain API Keys setup UI + **`"Hey Jarvis"` ↔ `"Bye Jarvis"` Wake Standby / Active Session** state machine.
4. **Task 4:** Create `mobile/termux/jarvis_daemon.py`, `mobile/termux/setup_termux.sh`, and update `mobile/ANDROID_SETUP.md` for Samsung M35 **Screen-OFF 24/7 listening**.
5. **Task 5:** Expand `tests/test_jarvis_hub.mjs` with tests for DC1–DC5, run tests, sync LaunchAgents (`./scripts/install_launchagents.sh`), verify live tunnel/API endpoints, and update `PROGRESS.md`.
