# Spec: F8 — Obsidian Portable Markdown Second Brain Importers & Search

## What & Why
Expand Uday's portable Obsidian Second Brain (`~/JarvisVault`) from basic note saving + Chrome bookmarks into a full multi-source personal knowledge base covering **YouTube** (links, playlists & transcripts), **GitHub** (repos & starred projects via `gh`), **Apple Notes**, **WhatsApp** (`.txt` exports + live SQLite digests), **ChatGPT `conversations.json` exports**, and **Chrome bookmarks** — all searchable via `searchVault()` and triggerable from Jarvis Brain or `/api/vault/import`.

## In Scope
1. **Bulk Importers (`second-brain/importers.mjs`):**
   - `importYouTubeUrl({ url, limit })`: Uses `yt-dlp` (`--skip-download --dump-single-json`) for video/playlist metadata + English VTT transcript extraction into `10-YouTube/`.
   - `importGitHubKnowledge({ limit })`: Uses `/opt/homebrew/bin/gh` to import Uday's repos + starred repos into `30-Knowledge/GitHub-Knowledge.md`.
   - `importAppleNotes({ limit })`: Uses `/usr/bin/osascript` (`Notes.app`) to import recent notes into `30-Knowledge/` (deduped).
   - `importChatGptExport({ filePath, limit })`: Parses ChatGPT `conversations.json` export into `30-Knowledge/` Markdown notes.
   - Keep existing `importWhatsAppExport` and `importYouTubeLinks` backward-compatible.
2. **Brain & Hub Integration:**
   - Add `import_knowledge` tool to `jarvis-hub/brain_engine.mjs`.
   - Add `POST /api/vault/import` and `GET /api/vault/search` to `jarvis-hub/server.mjs`.

## Out of Scope
- Paid cloud vector DBs or proprietary Obsidian Sync subscriptions.

## Done Criteria (Pass / Fail)
- [x] **DC1:** `specs/f8-second-brain-importers.md` exists with scope and Done Criteria.
- [x] **DC2:** `second-brain/importers.mjs` implements `importYouTubeUrl`, `importGitHubKnowledge`, `importAppleNotes`, and `importChatGptExport` alongside existing importers.
- [x] **DC3:** `brain_engine.mjs` exposes `import_knowledge` and `server.mjs` exposes `POST /api/vault/import` and `GET /api/vault/search`.
- [x] **DC4:** `tests/test_jarvis_hub.mjs` verifies ChatGPT export import -> `GET /api/vault/search` -> `GET /api/vault` stats, and `POST /api/vault/import` (`chrome_bookmarks`), plus live `gh` import check.
- [x] **DC5:** `node tests/test_jarvis_hub.mjs` passes all tests and `./scripts/install_launchagents.sh` deploys cleanly with `/health` HTTP 200.
