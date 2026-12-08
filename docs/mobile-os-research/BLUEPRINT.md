# Project JARVIS Mobile — Architecture & Research Blueprint

## 1. Target Hardware & Constraints
- **Device:** Samsung Galaxy M35 5G (`SM-M356B`), Exynos 1380 (ARM64), 6 GB RAM, Android 14/15 (API 34/35) with Samsung One UI.
- **Hard Constraints:** ₹0 cost, no root, no mandatory PC during normal operation, Bixby left untouched, strict privacy & human-in-the-loop safety.
- **Build Constraint:** Built in the cloud via GitHub Actions (`ubuntu-latest` Android SDK + Gradle) so 0 MB of Android SDK/Gradle is required on the host laptop.

## 2. Existing Projects Evaluated (Summary)
| Project / Tech | Architecture | Root / PC? | M35 Verdict |
|---|---|---|---|
| **Android `AccessibilityService`** | Native OS API (`AccessibilityNodeInfo` + `dispatchGesture`) | No root, No PC | **Primary Engine** — `<100ms` UI tree, low RAM, works offline & on-device |
| **DroidRun / Mobilerun Portal** (`droidrun/mobilerun-portal`) | Kotlin Accessibility APK + LLM/VLM planner | No root | Strong reference architecture; our `JarvisAccessibilityService` adapts the same zero-root Accessibility + gesture model with built-in ₹0 multi-provider routing & Approval Gate |
| **Appium / UIAutomator2** | Instrumentation server over ADB | Needs ADB/PC | Unsuitable for standalone phone-only operation |
| **Shizuku** | Wireless ADB privileged binder | Needs wireless ADB re-pair after reboot | Optional future extension, not required for core UI automation |
| **Tasker / AutoInput** | Closed-source paid apps | No root | Rejected (paid/proprietary; we use open-source native Kotlin) |
| **MediaProjection Screenshot + Local VLM** | Framebuffer capture + 2B-7B VLM | No root | Causes 6 GB RAM pressure & thermal throttling if run continuously; kept secondary to Accessibility Tree |

## 3. Hybrid Perception & Action Architecture
1. **Eyes (Primary):** `AccessibilityService.rootInActiveWindow` traverses visible nodes and assigns numeric IDs (`[0]`, `[1]`, ...) with text, `contentDescription`, bounds, and clickable/editable/scrollable flags.
2. **Hands:** `dispatchGesture` (tap, long-press, swipe, scroll), `performAction(ACTION_SET_TEXT)` for reliable typing, and `performGlobalAction` (`BACK`, `HOME`, `RECENTS`, `NOTIFICATIONS`).
3. **AI Brain (₹0 Routing):**
   - Online: Gemini (`gemini-2.5-flash`) -> Groq (`llama-3.3-70b-versatile`) -> OpenRouter (`:free`).
   - Offline: Local Termux `llama.cpp` (`qwen2.5-1.5b-instruct-q4_k_m.gguf`) HTTP bridge when available.
4. **Security & Approval Gate:**
   - Respects `FLAG_SECURE` and banking/UPI packages (never captures or auto-acts on sensitive screens).
   - Blocks password inputs (`isPassword`) from AI inspection.
   - Requires explicit user tap confirmation before any `send`, `pay`, `transfer`, `delete`, `uninstall`, or `allow permission` action.
   - Persistent Emergency Stop notification & in-app abort flag.

## 4. Samsung One UI Setup Notes
- Enable **Jarvis Mobile Agent** under `Settings -> Accessibility -> Installed apps`.
- Android 13+/14+ Restricted Settings (for sideloaded APKs): if Accessibility toggle is greyed out, open `Settings -> Apps -> Jarvis Mobile Agent -> ⋮ (top right) -> Allow restricted settings`.
- Set Battery usage to **Unrestricted** (`Settings -> Apps -> Jarvis Mobile Agent -> Battery -> Unrestricted`) so One UI does not kill background tasks.
