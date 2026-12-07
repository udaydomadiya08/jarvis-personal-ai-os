# Spec: F12 — Creative Studio & Web Deploy Connectors

## What & Why
Wire and document **₹0 Creative Studio & Web Deploy connectors** (`Voicebox`/Kokoro, `Google Stitch`, `Dyad` -> GitHub/Vercel, `Qwen Image`, `ACE-Step`, `ComfyUI`) inside `jarvis-hub` without downloading multi-GB AI weights onto the 8 GB M1 Mac (keeping SSD free >= 12 GB floor).

## In Scope
1. **Connectors (`jarvis-hub/creative_studio.mjs`):**
   - `getCreativeConnectorsStatus()`: Reports live local tools (`kokoro_tts`, `ffmpeg`, `gh`, `vercel`) and configured remote/Windows-RTX/Colab endpoints (`~/.jarvis/creative-endpoints.json`).
   - `saveCreativeEndpoints(updates)`: Saves optional URLs (`comfyui`, `voicebox`, `acestep`, `qwenImage`).
   - `runCreativeAction({ action, ... })`:
     - `status`: returns connector health.
     - `voiceover`: synthesizes WAV via Kokoro `:8788` (or `voicebox` endpoint) into `~/Documents/Jarvis-Creative/`.
     - `render_short`: renders a `1080x1920` MP4 via `ffmpeg`.
     - `open_stitch` / `open_dyad`: opens Google Stitch (`stitch.withgoogle.com`) or Dyad (`dyad.sh`) in browser.
     - `comfy_prompt` / `music_gen`: dispatches to configured `COMFYUI_URL` / `ACESTEP_URL` / `QWEN_IMAGE_URL` or returns clean endpoint instructions.
2. **Documentation (`docs/CREATIVE_STUDIO.md`):**
   - Documents all 6 connectors, how to point `COMFYUI_URL`/`ACESTEP_URL`/`QWEN_IMAGE_URL` at Uday's Windows RTX laptop or free Colab, and `Dyad -> GitHub -> Vercel` deploy flow.
3. **Brain & Hub API:**
   - `brain_engine.mjs` adds `creative_studio` tool.
   - `server.mjs` adds `GET /api/creative/status`, `POST /api/creative/endpoints`, `POST /api/creative/run`.

## Out of Scope
- Installing multi-GB ComfyUI/Qwen/ACE-Step checkpoints on the M1 MacBook.

## Done Criteria (Pass / Fail)
- [x] **DC1:** `specs/f12-creative-studio.md` and `docs/CREATIVE_STUDIO.md` exist and cover all 6 connectors cleanly.
- [x] **DC2:** `jarvis-hub/creative_studio.mjs` implements status, endpoint config (`0600`), Kokoro/Voicebox voiceover, FFmpeg short render, and remote ComfyUI/ACE-Step/Qwen dispatch.
- [x] **DC3:** `brain_engine.mjs` exposes `creative_studio`; `server.mjs` exposes `/api/creative/status`, `/api/creative/endpoints`, and `/api/creative/run`.
- [x] **DC4:** `tests/test_jarvis_hub.mjs` verifies `/api/creative/status`, endpoint saving, and `creative_studio` action dispatch without mutating user files.
- [x] **DC5:** `node tests/test_jarvis_hub.mjs` passes all tests, `./scripts/install_launchagents.sh` deploys cleanly, `/health` returns HTTP 200, and `F12` is marked `passes: true` in `features.json`.
