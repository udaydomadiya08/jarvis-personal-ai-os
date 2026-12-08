# Feature Spec: Always-On Background Wake & Screen-Off Execution (JARVIS + FRIDAY)

## 1. Why & What
- **Problem:**
  1. **Mac (`JARVIS`):** `"Hey Jarvis"` currently listens only when a browser tab (`http://127.0.0.1:8787`) is open AND the user manually enables Hands-Free (`handsFree` defaults to `false`). When the tab is closed or Chrome isn't focused on JARVIS, Mac gives zero response. Also `com.jarvis.awake.plist` only passes `caffeinate -s` (AC-only), so display-off on battery allows idle CPU sleep, and Groq Whisper STT echoed the static hint prompt words into chat history.
  2. **Mobile (`FRIDAY`):** `FridayWakeService` runs as a foreground service, but lacks `WAKE_LOCK` permission/CPU partial wake lock, isn't on Android Doze/Battery whitelist, has no screen-off/screen-on recovery receiver, and routes every voice goal (even quick voice Q&A) through UI accessibility `AgentRunner`—which fails or hits lockscreen nodes when the screen is OFF or locked.
- **Goal:** Both AIs listen and answer reliably 24/7 in the background:
  - **Mobile `FRIDAY`**: hears `"Hey FRIDAY"` / `"Bye FRIDAY"` and answers even when the phone screen is **OFF** (locked, not powered off); pure voice Q&A answers directly over TTS with screen off, while UI/app actions wake the screen and proceed if unlocked or cleanly ask for unlock if Keyguard-locked.
  - **Mac `JARVIS`**: native background macOS LaunchAgent (`JarvisWake.app`, `com.jarvis.wake`) listens for `"Hey Jarvis"` / `"Bye Jarvis"` via `AVAudioEngine` -> `/api/stt` -> `/api/chat` -> `/api/tts` (Kokoro `am_fenrir`) without requiring Chrome to be open, surviving display-off/lock (`caffeinate -i -s`).

## 2. Scope & Out of Scope
- **In Scope:**
  - Android: `WAKE_LOCK` + `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, Doze whitelist/background op, `PARTIAL_WAKE_LOCK` during wake listening/execution, `ACTION_SCREEN_OFF` / `ACTION_USER_PRESENT` listener recovery, lockscreen-aware routing (`LlmClient` direct voice answer when screen off/locked vs `AgentRunner` UI automation when unlocked), battery exemption prompt in `MainActivity`.
  - Mac: Swift Cocoa menu-bar-only (`LSUIElement=1`) `JarvisWake.app` compiled locally via `swiftc`, reading `~/.jarvis/hub-token` at runtime, VAD-gated capture -> `127.0.0.1:8787` `/api/stt`, `/api/chat`, `/api/tts`, `/api/approvals/:id/decide`, browser-mic coordination endpoint so browser Hands-Free and daemon never double-reply, `com.jarvis.wake.plist`, `caffeinate -i -s`, and Whisper prompt-echo fix in `server.mjs`.
- **Out of Scope / Platform Limits:**
  - Powered-off phone/Mac cannot run software.
  - MacBook Air lid-closed sleep (without external display) is enforced by macOS hardware and not bypassed.
  - Lockscreen PIN/biometric cannot be bypassed (`clamping` to security rules — UI actions on a locked phone ask user to unlock).

## 3. Security & Privacy Requirements
- `JarvisWake.app` binds/talks exclusively to `http://127.0.0.1:8787` (`HUB_TOKEN` read from `~/.jarvis/hub-token`, never hardcoded or logged); audio stays in RAM (`Data`) and is never written to disk.
- `JarvisWake.app` uses ad-hoc code signing + standard `NSMicrophoneUsageDescription` so macOS TCC manages mic permission cleanly (never bypassing TCC).
- On locked Android screen, UI/private-app automation never runs behind lockscreen; destructive/external-send approvals still require explicit voice confirmation.

## 4. Done Criteria (Testable Checklist)
- [ ] `jarvis-hub/server.mjs` cleans Groq Whisper prompt-echo hallucinations and exposes `/api/wake/client-mic` + `/api/wake/status` without breaking existing `/api/*` auth/Origin/CSRF tests.
- [ ] `scripts/install_launchagents.sh` builds `~/.jarvis/app/JarvisWake.app`, installs `com.jarvis.wake.plist`, updates `com.jarvis.awake.plist` (`-i -s`), syncs `~/.jarvis/app`, and all LaunchAgents (`tts`, `hub`, `awake`, `tunnel`, `wake`, `securitywatch`) show healthy status.
- [ ] `JarvisWake` binary builds with 0 errors/warnings under `swiftc`, connects to `127.0.0.1:8787`, skips double-reply when browser Hands-Free is active, and passes local unit/integration tests + `mac_security_audit.mjs`.
- [ ] Android APK compiles cleanly in CI (`./gradlew assembleDebug` / GitHub Actions) with `WAKE_LOCK`, screen-off direct voice Q&A, wake-to-unlock UI prompt, and battery-exemption support.
- [ ] Live M35 verification (`adb -t <id>`): `com.jarvis.mobileagent` whitelisted from Doze, screen turned OFF (`KEYCODE_POWER`, `Display Power: state=OFF`), `FridayWakeService` + `JarvisAccessibilityService` remain active and responsive in logcat without crash or music-focus loops.
- [ ] Both commits pushed cleanly with `node tests/test_jarvis_hub.mjs` passing and clean working tree.

## 5. Ordered Tasks
1. **Mobile FRIDAY Screen-Off Hardening (`AndroidManifest.xml`, `LlmClient.kt`, `FridayWakeService.kt`, `MainActivity.kt`)**: Add `WAKE_LOCK`, `PARTIAL_WAKE_LOCK` + screen-off recovery, direct voice-answer fast path in `LlmClient` when screen is off/locked or query is pure Q&A, wake+unlock prompt when UI app control is needed while locked, push & build APK via GitHub Actions.
2. **Mac Server Coordination & STT Fix (`jarvis-hub/server.mjs`, `jarvis-hub/public/app.js`, `tests/test_jarvis_hub.mjs`)**: Clean Whisper STT prompt hint & echo filter, add `/api/wake/client-mic` + `/api/wake/status` heartbeat so Chrome Hands-Free and `JarvisWake.app` never collide.
3. **Native Mac `JarvisWake.app` (`jarvis-hub/wake-mac/JarvisWake.swift`, `Info.plist`, `build_wake_app.sh`, `scripts/install_launchagents.sh`, `com.jarvis.awake.plist`)**: Build minimal `AVAudioEngine` VAD + TTS playback app, wire `com.jarvis.wake.plist` and `-i -s` keep-awake.
4. **Live End-to-End Verification**: Run `test_jarvis_hub.mjs`, `mac_security_audit.mjs`, verify `JarvisWake.app` running + connected to `127.0.0.1:8787`, install new FRIDAY APK onto M35, whitelist Doze, turn M35 screen OFF, verify live service/logcat/health.
