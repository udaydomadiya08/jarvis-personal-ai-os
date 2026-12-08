# Feature Spec: Mobile Screen-Off Dual-Persona Always-On Wake (JARVIS + FRIDAY)

## 1. Why & What
- **Problem:** On Samsung Galaxy M35 (`com.jarvis.mobileagent`), `FridayWakeService` only listened for `"Hey FRIDAY"` / `"Bye FRIDAY"` (ignoring `"Hey JARVIS"` / `"Bye JARVIS"`), lacked `WAKE_LOCK` / Android Doze whitelist & screen-off recovery, muted standby listening if `isMusicActive` flagged even at zero volume, and routed pure voice questions through `AgentRunner` UI automation—which stalled when the phone screen was off or locked.
- **Goal:** Both personas (**JARVIS** and **FRIDAY**) run 24/7 on the mobile phone, **even when the screen is OFF / locked** (not powered off):
  - **Standby (Default):** Continuously listens ONLY for explicit wake phrases (`"Hey JARVIS"` / `"Hey FRIDAY"`). Responds to **nothing** else until woken.
  - **Wake (`"Hey JARVIS"` / `"Hey FRIDAY"`):** Wakes the chosen persona (`activePersona = JARVIS | FRIDAY`), runs trailing command immediately or says `"Yes, <persona> listening."`.
  - **Sleep (`"Bye JARVIS"` / `"Bye FRIDAY"` / `"Go to sleep"`):** Clears active session & pending unlock goals, speaks `"Standing by."`, returns strictly to silent standby.
  - **Screen-Off Reliability:** Holds `PARTIAL_WAKE_LOCK`, uses Doze exemption + `ACTION_SCREEN_OFF`/`ACTION_USER_PRESENT` receiver + 25s recognizer watchdog, answers pure voice queries directly via `LlmClient.answerVoiceQuery` over TTS with screen off, and wakes screen + queues until unlock if UI app control is requested while locked.

## 2. Scope & Out of Scope
- **In Scope:** Android `AndroidManifest.xml`, `FridayWakeService.kt`, `LlmClient.kt`, `MainActivity.kt`; Mac `server.mjs` Whisper STT prompt-echo fix & `scripts/install_launchagents.sh` (`caffeinate -i -s` without unwanted Mac voice daemon).
- **Out of Scope:** Powered-off devices; lockscreen PIN/biometric bypass; laptop background wake daemon (`JarvisWake`).

## 3. Done Criteria (Testable Checklist)
- [ ] Mobile APK compiles cleanly in CI with `WAKE_LOCK`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, dual-persona (`JARVIS` & `FRIDAY`) strict wake/sleep gating, screen-off voice Q&A (`LlmClient.answerVoiceQuery`), and lockscreen-safe UI deferral.
- [ ] M35 has new APK installed, `com.jarvis.mobileagent` whitelisted in Doze (`dumpsys deviceidle whitelist`), `RUN_ANY_IN_BACKGROUND allow`, and Accessibility + all 3 foreground services active.
- [ ] Live verification with M35 screen **physically OFF (`Dozing` / `Asleep`)**: `FridayWakeService`, `PARTIAL_WAKE_LOCK`, and `SodaSpeechRecognizer` remain active without error/spin loops, `"Hey JARVIS"` / `"Hey FRIDAY"` / `"Bye JARVIS"` / `"Bye FRIDAY"` wake/sleep logic verified, and Mac LaunchAgents (`tts`, `hub`, `awake`, `tunnel`, `securitywatch`) synced with `node tests/test_jarvis_hub.mjs` + `mac_security_audit.mjs` passing.
