# Spec: F9 — Autonomous Browser Agent (`playwright-core`) & Assignment Execution

## 1. Problem & Goal
Uday wants JARVIS (from phone voice or chat) to autonomously complete real assignments and multi-step web tasks on his MacBook using the Chrome browser — including researching, interacting with web apps (YouTube, ChatGPT, Gemini web, Google Docs, coursework portals), reading local assignment files, and saving clean finished deliverables with visual/DOM verification.

## 2. Scope
- **Minimal-footprint `playwright-core` (< 5 MB, zero Chromium download):** Uses existing `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` with:
  1. **CDP Attach (`http://127.0.0.1:9222`)** when Chrome is running with remote debugging (accesses Uday's signed-in Gemini/ChatGPT/YouTube/LMS tabs).
  2. **Isolated Persistent Agent Profile (`~/.jarvis/chrome-agent-profile`)** launched automatically as fallback when CDP `9222` is not open, so browsing works out of the box anytime.
- **`jarvis-hub/browser_agent.mjs`:** Real Playwright Chrome actions:
  - `open` / `navigate` (`url`)
  - `extract` (title, URL, visible text up to 4000 chars, clickable links/buttons/inputs summary)
  - `click` (by visible text, role/label, or CSS selector)
  - `type` (fill input/textarea/contenteditable + optional `submit: true`)
  - `press` (`Enter`, `Escape`, `PageDown`, etc.)
  - `scroll` (`down` / `up` pixels)
  - `screenshot` (captures viewport JPEG to `~/.jarvis/hub-data/last-browser.jpg` and returns base64 for Vision verification!)
  - `close` (closes managed browser session cleanly to free 8 GB RAM!)
- **`jarvis-hub/assignment_tools.mjs`:** Safe local file & assignment deliverable helpers (strictly scoped to `~/Documents`, `~/Downloads`, `~/Desktop`, `~/JarvisVault`, blocking `.jarvis`/`.ssh`/`.env`/credentials):
  - `find_files` (`mdfind` / directory search)
  - `read_document` (`.txt`, `.md`, `.json`, `.csv`, `.py`, `.js`, `.html`, plus `.docx`/`.rtf` via macOS `/usr/bin/textutil` and `.pdf` via `pypdf`/Python or `mdimport` fallback)
  - `write_deliverable` (saves `.md`, `.txt`, `.html`, or converts `.html`/`.md` to `.docx` via built-in `/usr/bin/textutil -convert docx` cleanly with zero extra bloat!)
- **Upgrade `jarvis-hub/brain_engine.mjs`:**
  - Wire `browser` + `find_files` + `read_document` + `write_deliverable` tools into the AI Brain prompt & executor.
  - Increase `MAX_BRAIN_STEPS` from `4` to `8` so full `Read Assignment -> Browse/Research -> Write Deliverable -> Verify` tasks complete in one turn.
  - Feed `browser` screenshot into the next Vision step when a vision provider is active.
- **Keep Approval Gate intact:** Never auto-submit final forms, send emails/WhatsApp, or delete user files without approval.

## 3. Out of Scope
- Downloading a duplicate 400 MB Playwright Chromium binary (must reuse `/Applications/Google Chrome.app` to protect the `12 GB` SSD safety floor).
- Bypassing CAPTCHAs, anti-bot walls, or login gates automatically.

## 4. Testable Done Criteria (Pass/Fail)
- [x] **DC1:** `playwright-core` installed cleanly in `jarvis-hub/` with zero Chromium binary download (`df -h /` stays >= 12 GiB free).
- [x] **DC2:** `browser_agent.mjs` passes real headless/headed Chrome integration test against a local mock HTTP test page (navigate -> extract DOM & links -> fill input -> click submit -> verify updated text -> capture JPEG screenshot -> close cleanly freeing RAM).
- [x] **DC3:** `assignment_tools.mjs` safely reads `.txt`/`.md` and writes a `.docx` deliverable via macOS `/usr/bin/textutil`, while strictly rejecting out-of-scope paths (`~/.jarvis`, `/etc`, `..`).
- [x] **DC4:** `brain_engine.mjs` executes a multi-step assignment + browser workflow in `tests/test_jarvis_hub.mjs` (`find_files` -> `browser` -> `write_deliverable`) without errors.
- [x] **DC5:** `node tests/test_jarvis_hub.mjs` passes after final edit, LaunchAgents sync via `./scripts/install_launchagents.sh`, `features.json` `F9` marked `true`, and `PROGRESS.md` updated.

## 5. Ordered Tasks
1. **Task 1:** Install `playwright-core` (`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`) in `jarvis-hub/` and verify Mac SSD stays >= 12 GiB free.
2. **Task 2:** Build `jarvis-hub/browser_agent.mjs` (CDP attach + isolated Chrome fallback, extract/click/type/scroll/screenshot/close).
3. **Task 3:** Build `jarvis-hub/assignment_tools.mjs` (safe path-scoped `find_files`, `read_document`, `write_deliverable` with `.docx` conversion via `textutil`).
4. **Task 4:** Wire `browser`, `find_files`, `read_document`, `write_deliverable` into `jarvis-hub/brain_engine.mjs` (`MAX_BRAIN_STEPS = 8`) + live browser screenshot feedback.
5. **Task 5:** Add integration tests for DC2–DC4 in `tests/test_jarvis_hub.mjs`, run tests, sync LaunchAgents, mark `F9: true` in `features.json`, and update `PROGRESS.md`.
