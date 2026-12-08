# Spec: JARVIS Mobile Android Agent (`mobile/android-agent`)

## Objective
Build a lightweight, native Kotlin Android app (`com.jarvis.mobileagent`) that lets AI physically see and operate a Samsung Galaxy M35 5G (`SM-M356B`, Android 14/15 API 34/35, One UI, 6 GB RAM, Exynos 1380 ARM64) with **₹0 cost**, **no root**, **no mandatory PC dependency during normal operation**, and **Bixby untouched**.

## Scope
- **Perception (The Eyes):**
  - Primary: Android `AccessibilityService` UI tree (`AccessibilityNodeInfo`) serialized into a compact indexed JSON list of visible elements (`index`, `text`, `contentDesc`, `viewId`, `className`, `bounds`, `clickable`, `editable`, `scrollable`).
  - Sensitive-screen guard: Detect `FLAG_SECURE`, banking/UPI packages, and password fields (`isPassword`); redact/block screen capture and halt autonomous writes on sensitive screens.
- **Execution (The Hands):**
  - `AccessibilityService.dispatchGesture` for `tap(x, y)`, `double_tap(x, y)`, `long_press(x, y)`, `swipe(x1, y1, x2, y2, ms)`, `scroll(direction)`.
  - `AccessibilityNodeInfo.performAction` for `ACTION_CLICK`, `ACTION_SET_TEXT`, `ACTION_SCROLL_FORWARD/BACKWARD`.
  - Global actions: `BACK`, `HOME`, `RECENTS`, `NOTIFICATIONS`.
  - App launch via `PackageManager.getLaunchIntentForPackage` / fuzzy app-name lookup.
- **Autonomous Loop (ReAct State Machine):**
  - `OBSERVE -> PLAN/SELECT_ACTION -> APPROVAL_CHECK -> EXECUTE -> VERIFY -> LOG`
  - Max step cap per task (default 15) + live floating/notification **Emergency Stop** button.
- **AI Backends (₹0 Tiered Routing):**
  1. **Gemini** (`gemini-2.5-flash` free tier) via user-configured API key (stored in `EncryptedSharedPreferences` / local private prefs, never committed).
  2. **Groq** (`llama-3.3-70b-versatile` / `openai/gpt-oss-120b` free tier) fallback.
  3. **OpenRouter** (`:free` models) fallback.
  4. **On-Device / Termux Offline** (`http://127.0.0.1:8789/plan` or local rule/llama.cpp bridge when offline).
- **Safety & Approval Gate:**
  - Any action targeting messaging send buttons, payments/UPI, delete/uninstall/format, or permission-grant dialogs triggers a mandatory **Human Approval Dialog** before execution.
  - Local execution log stored on-device.

## Out of Scope
- Bypassing `FLAG_SECURE`, root exploits, or Play Integrity workarounds.
- Installing Android Studio or Android SDK on the MacBook (6.8 GB SSD constraint -> **compile exclusively via GitHub Actions `ubuntu-latest`**).

## Acceptance Criteria
1. Kotlin Android project under `mobile/android-agent/` builds cleanly to `app-debug.apk` on GitHub Actions (`ubuntu-latest`, `targetSdk 34`, `minSdk 26`).
2. `JarvisAccessibilityService` extracts interactive UI nodes, executes tap/swipe/type/back/home/scroll/open_app, and honors Emergency Stop immediately.
3. `ApprovalGate` intercepts sensitive actions (send, pay, delete, grant permission) and sensitive packages/password fields.
4. `AgentPlanner` runs the Observe -> Select Action -> Execute -> Verify loop with Gemini/Groq/OpenRouter free-tier JSON tool-calling and local fallback.
5. `MainActivity` provides task prompt input, live step log, API key/provider settings (saved locally), Accessibility Settings shortcut, and Emergency Stop control.
