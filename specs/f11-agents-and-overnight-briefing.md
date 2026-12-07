# Spec: F11 — OpenClaw/Hermes Integration, Overnight Queue & Morning Briefing

## What & Why
Complete **F11** by wiring **OpenClaw Gateway** (`127.0.0.1:18789`) and **Hermes Agent** (`hermes` CLI) directly into `jarvis-hub` Brain, plus adding an **Overnight Queue & Morning Briefing** system (paired with the already-deployed 24/7 Samsung M35 `"Hey Jarvis"` Termux daemon) that summarizes overnight results, WhatsApp/Gmail deadlines (`48h/24h/12h/6h`), and Mac health — and can optionally push to **Telegram**.

## In Scope
1. **OpenClaw & Hermes Bridge (`jarvis-hub/agent_bridge.mjs`):**
   - `getAgentBridgeStatus()`: Checks `openclaw` & `hermes` binary availability and `127.0.0.1:18789` gateway reachability.
   - `delegateToExternalAgent({ agent: "hermes" | "openclaw", prompt, timeoutMs })`: Runs `hermes -z <prompt>` or `openclaw agent -m <prompt> --json` safely with timeout & truncated output (no secrets).
2. **Overnight Queue & Morning Briefing (`jarvis-hub/overnight_briefing.mjs`):**
   - `enqueueOvernightTask({ title, prompt, agent })` & `listOvernightTasks()` stored in `~/.jarvis/hub-data/overnight-queue.json`.
   - `runNextOvernightTask()`: Executes a queued task via `agent_bridge` (or fallback summary), saves a note to `~/JarvisVault/40-Logs/`, and updates status (`queued` -> `completed` | `failed`).
   - `buildMorningBriefing()`: Aggregates overnight completed tasks, open WhatsApp/Gmail deadlines from `proactive_tasks.mjs`, pending approvals count, and Mac disk/RAM health into a crisp spoken/text briefing.
   - `deliverTelegramBriefing(text)`: Sends via `openclaw message send --channel telegram` (when configured) or direct Telegram Bot API if `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` are set; gracefully reports unconfigured instead of failing.
3. **Brain & Hub API:**
   - `brain_engine.mjs` adds `agent_delegate` and `overnight_queue` tools.
   - `server.mjs` adds `GET /api/agents/status`, `POST /api/agents/delegate`, `GET/POST /api/overnight/queue`, and `POST /api/briefing/morning`.

## Out of Scope
- Hardcoding any Telegram bot token or OpenClaw gateway token in repo files.

## Done Criteria (Pass / Fail)
- [x] **DC1:** `specs/f11-agents-and-overnight-briefing.md` exists with scope and Done Criteria.
- [x] **DC2:** `jarvis-hub/agent_bridge.mjs` implements `getAgentBridgeStatus` and `delegateToExternalAgent` supporting `hermes` and `openclaw` (verified with mock binaries + live status check).
- [x] **DC3:** `jarvis-hub/overnight_briefing.mjs` implements overnight queueing, execution into `~/JarvisVault/40-Logs/`, `buildMorningBriefing()`, and graceful `deliverTelegramBriefing()`.
- [x] **DC4:** `brain_engine.mjs` exposes `agent_delegate` and `overnight_queue`; `server.mjs` exposes `/api/agents/status`, `/api/agents/delegate`, `/api/overnight/queue`, and `/api/briefing/morning`.
- [x] **DC5:** `node tests/test_jarvis_hub.mjs` passes all tests, `./scripts/install_launchagents.sh` deploys cleanly, `/health` returns HTTP 200, and `F11` is marked `passes: true` in `features.json`.
