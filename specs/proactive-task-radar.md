# Spec: Proactive Task & Deadline Radar (Intelligent WhatsApp/Gmail Classifier)

## What & Why
Uday wants Jarvis to **intelligently monitor his WhatsApp (distinguishing Personal DMs vs Group chats) and Gmail** for tasks, assignments, submissions, and deadlines given to him — and **proactively remind him** (*"Sir, did you complete your [task] from [person/group] due [deadline]?"*) **without** ever doing the assignment/task autonomously unless Uday explicitly asks it to.

## In Scope
1. **Personal vs Group Classification (`jarvis-hub/proactive_tasks.mjs`):**
   - WhatsApp JIDs ending in `@g.us` are classified as `group` (with `groupName` + sender context); 1-on-1 JIDs (`@s.whatsapp.net` / `@lid`) are classified as `personal`.
   - Gmail threads are classified as `gmail`.
2. **Intelligent Task & Deadline Extraction:**
   - Uses Uday's active AI provider (Gemini / Groq / OpenRouter / OmniRoute / local Ollama) with a strict JSON extractor prompt to separate real actionable tasks/deadlines/assignments from casual chatter.
   - Includes a fast deterministic heuristic fallback if all cloud/local models are offline/rate-limited.
   - Deduplicates extracted items into `~/.jarvis/hub-data/tasks-intel.json` (`status: "open" | "done" | "dismissed"`).
3. **Early Lead-Time Milestone Reminders (48h / 24h / 12h / 6h Before Deadline — Never Last-Minute, Never Auto-Executes):**
   - Resolves `dueAt` ISO timestamp from relative/weekday deadlines (`tomorrow`, `in 2 days`, `Friday 5 PM`, etc.).
   - Fires early gentle check-in reminders at **48h (2 days)**, **24h (1 day)**, **12h**, and **6h** before `dueAt` (tracking `remindedStages` so each milestone fires once).
   - Periodic background scan respects `class` / `meeting` / `night` silent modes (`silent: true` during class/meeting).
   - Gentle check-in prompt: *"Sir, [2 days / 1 day / 12 hours / 6 hours] left for ... Did you complete it?"* — user can mark **Done**, **Dismiss**, or explicitly tell Jarvis to help/do it.
4. **Hub API, Brain Tool & Phone UI:**
   - `GET /api/tasks/intel`, `POST /api/tasks/intel/scan`, `POST /api/tasks/intel/:id/status` in `jarvis-hub/server.mjs`.
   - `task_radar` tool in `jarvis-hub/brain_engine.mjs` (`scan`, `list`, `complete`, `dismiss`).
   - Phone UI **Tasks** tab shows extracted WhatsApp Personal / WhatsApp Group / Gmail tasks with `Done` and `Ask Jarvis` buttons.

## Out of Scope
- Automatically starting, writing, or submitting any assignment without Uday's explicit command.

## Done Criteria (Pass / Fail)
- [x] **DC1:** `specs/proactive-task-radar.md` exists with scope and Done Criteria.
- [x] **DC2:** `jarvis-hub/proactive_tasks.mjs` accurately classifies WhatsApp `@g.us` as `group` vs `@s.whatsapp.net` as `personal`, ignores casual chat, and extracts real tasks + deadlines (tested with both AI mock and heuristic fallback).
- [x] **DC3:** Extracted tasks persist in `tasks-intel.json` with deduplication and `open`/`done`/`dismissed` lifecycle; never auto-executes assignments.
- [x] **DC4:** `server.mjs` exposes `GET /api/tasks/intel`, `POST /api/tasks/intel/scan`, and `POST /api/tasks/intel/:id/status`; `brain_engine.mjs` exposes `task_radar`; `public/index.html` + `public/app.js` render them cleanly.
- [x] **DC5:** `node tests/test_jarvis_hub.mjs` passes all existing + new Proactive Task Radar tests, `./scripts/install_launchagents.sh` deploys cleanly, and `/health` returns HTTP 200.
