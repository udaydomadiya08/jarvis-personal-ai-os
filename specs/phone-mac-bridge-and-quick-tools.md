# Feature Spec: Phone -> Mac Second Brain Bridge & Screen-Off Quick Tools

## 1. Why & What
- **Problem:** Mobile `FRIDAY` & `JARVIS` can answer voice Q&A and drive Android UI apps, but cannot yet toggle phone hardware utilities (`flashlight`, `timer`, `alarm`) without UI automation or read/write to the Mac `jarvis-hub` Second Brain (`~/JarvisVault`, `tasks-intel`, Mac delegation) over the existing HTTPS tunnel.
- **Goal:** Add instant, screen-off-compatible **Quick Tools** and **Phone -> Mac Bridge** in `com.jarvis.mobileagent`:
  1. **Flashlight (`torch` on/off):** Instant `CameraManager.setTorchMode` without unlocking.
  2. **Timers & Alarms:** Parse natural durations/times -> `AlarmClock.ACTION_SET_TIMER` / `ACTION_SET_ALARM` with `EXTRA_SKIP_UI = true`.
  3. **Mac Second Brain (`~/JarvisVault`):** Save voice notes (`POST /api/vault/note`), search notes (`GET /api/vault/search`), and read upcoming deadlines (`GET /api/tasks/intel?status=open`).
  4. **Mac Delegation (`"on my mac..."` / `"ask my laptop..."`):** Forward commands to `POST /api/chat` with `Bearer <hub_token>` over HTTPS, reusing `hub_gist_url` auto-resolution on tunnel rotation.

## 2. Scope & Out of Scope
- **In Scope:** `AndroidManifest.xml` (`SET_ALARM` permission), `HubClient.kt` (shared HTTPS + Gist tunnel auto-resolver + Kokoro TTS + `/api/vault/*`, `/api/tasks/intel`, `/api/chat`), `QuickTools.kt` (torch, timer, alarm, Mac vault/tasks/delegation), `FridayWakeService.kt` integration.
- **Out of Scope:** No changes required to `jarvis-hub/server.mjs` (existing endpoints already enforce token auth, rate limit, Origin checks, and approvals).

## 3. Security & Privacy
- `HubClient` only allows `https://` URLs (enforced by `network_security_config.xml`), reads `hub_token` from `0600` `jarvis_agent_prefs.xml`, never logs tokens.
- Mac destructive/external actions still queue in `jarvis-hub` Approval Gate rather than auto-executing.

## 4. Done Criteria
- [ ] `HubClient.kt` & `QuickTools.kt` compile cleanly with zero warnings in GitHub Actions (`assembleDebug`).
- [ ] `FridayWakeService.kt` delegates `fetchKokoroWav` + `resolveTunnelFromGist` to `HubClient` (no duplicate network code) and routes `QuickTools.tryHandle` before `uiActionRegex`.
- [ ] Installed in-place on M35 via 1-step `adb install -r` (preserving `0600` prefs & permissions), verified active in `logcat`, and verified torch/timer/hub bridge paths cleanly.
