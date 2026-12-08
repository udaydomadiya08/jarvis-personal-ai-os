package com.jarvis.mobileagent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Path
import android.graphics.Rect
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume

class JarvisAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: JarvisAccessibilityService? = null
            private set

        @Volatile
        var lastCopiedText: String = ""

        val emergencyStopped = AtomicBoolean(false)
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        AccessibilityKeepAlive.startKeepAlive(applicationContext)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Events are observed on demand via rootInActiveWindow during each agent loop step.
    }

    override fun onInterrupt() {
        emergencyStopped.set(true)
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        AccessibilityKeepAlive.ensureAccessibilityEnabled(applicationContext)
        super.onDestroy()
    }

    private fun resolveActiveRoot(): AccessibilityNodeInfo? {
        rootInActiveWindow?.let { return it }
        return runCatching {
            windows.firstOrNull {
                it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.isActive && it.root != null
            }?.root ?: windows.firstOrNull {
                it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.root != null
            }?.root ?: windows.firstOrNull { it.root != null }?.root
        }.getOrNull()
    }

    suspend fun dumpScreenSnapshot(): ScreenSnapshot {
        val apps = getInstalledAppNames()
        var root = resolveActiveRoot()
        if (root == null) {
            delay(300L)
            root = resolveActiveRoot()
        }
        if (root == null) {
            delay(350L)
            root = resolveActiveRoot()
        }
        if (root == null) return ScreenSnapshot("unknown", emptyList(), false, false, apps)
        val pkg = root.packageName?.toString() ?: "unknown"
        val isSensitivePkg = ApprovalGate.isSensitivePackage(pkg)
        val collected = mutableListOf<UiElement>()
        var hasPassword = false

        fun traverse(node: AccessibilityNodeInfo?) {
            if (node == null || collected.size >= 180) return
            val rect = Rect()
            node.getBoundsInScreen(rect)
            val text = node.text?.toString()?.trim() ?: ""
            val desc = node.contentDescription?.toString()?.trim() ?: ""
            val viewId = node.viewIdResourceName?.substringAfterLast('/') ?: ""
            val cls = node.className?.toString() ?: "View"
            val isPwd = node.isPassword
            if (isPwd) hasPassword = true

            val visible = node.isVisibleToUser && rect.width() > 4 && rect.height() > 4
            val meaningful = node.isClickable || node.isEditable || node.isScrollable ||
                text.isNotEmpty() || desc.isNotEmpty()

            if (visible && meaningful) {
                collected.add(
                    UiElement(
                        index = collected.size,
                        text = if (isPwd) "" else text,
                        contentDesc = if (isPwd) "" else desc,
                        viewId = viewId,
                        className = cls,
                        bounds = rect,
                        clickable = node.isClickable,
                        editable = node.isEditable,
                        scrollable = node.isScrollable,
                        isPassword = isPwd
                    )
                )
            }
            for (i in 0 until node.childCount) {
                traverse(node.getChild(i))
            }
        }

        traverse(root)
        return ScreenSnapshot(
            packageName = pkg,
            elements = collected,
            isSensitivePackage = isSensitivePkg,
            hasPasswordField = hasPassword,
            installedApps = getInstalledAppNames()
        )
    }

    private fun getInstalledAppNames(): List<String> {
        val pm = packageManager
        val mainIntent = Intent(Intent.ACTION_MAIN, null).addCategory(Intent.CATEGORY_LAUNCHER)
        return runCatching {
            pm.queryIntentActivities(mainIntent, PackageManager.MATCH_ALL)
                .map { it.loadLabel(pm).toString().trim() }
                .filter { it.isNotEmpty() }
                .distinct()
                .sorted()
        }.getOrDefault(emptyList())
    }

    suspend fun executeAction(action: AgentAction, snapshot: ScreenSnapshot): String {
        if (emergencyStopped.get()) return "ABORTED: Emergency stop active"

        return when (action.action.lowercase()) {
            "tap" -> {
                val (cx, cy) = resolvePoint(action, snapshot)
                    ?: return "FAILED: No target coordinates or valid index"
                if (performTap(cx.toFloat(), cy.toFloat(), 60L)) "Tapped ($cx, $cy)"
                else "FAILED: Tap gesture rejected"
            }
            "double_tap" -> {
                val (cx, cy) = resolvePoint(action, snapshot)
                    ?: return "FAILED: No target coordinates or valid index"
                val first = performTap(cx.toFloat(), cy.toFloat(), 50L)
                val second = performTap(cx.toFloat(), cy.toFloat(), 50L)
                if (first && second) "Double-tapped ($cx, $cy)" else "FAILED: Double tap failed"
            }
            "long_press" -> {
                val (cx, cy) = resolvePoint(action, snapshot)
                    ?: return "FAILED: No target coordinates or valid index"
                if (performTap(cx.toFloat(), cy.toFloat(), 650L)) "Long-pressed ($cx, $cy)"
                else "FAILED: Long press rejected"
            }
            "type" -> {
                val inputText = action.text ?: return "FAILED: Missing text"
                setTextOnTarget(action.index, snapshot, inputText)
            }
            "scroll" -> {
                val dir = (action.direction ?: "down").lowercase()
                val dm = resources.displayMetrics
                val w = dm.widthPixels.toFloat()
                val h = dm.heightPixels.toFloat()
                val (x1, y1, x2, y2) = when (dir) {
                    "up" -> listOf(w * 0.5f, h * 0.30f, w * 0.5f, h * 0.78f)
                    "left" -> listOf(w * 0.20f, h * 0.5f, w * 0.85f, h * 0.5f)
                    "right" -> listOf(w * 0.85f, h * 0.5f, w * 0.20f, h * 0.5f)
                    else -> listOf(w * 0.5f, h * 0.78f, w * 0.5f, h * 0.28f)
                }
                if (performSwipe(x1, y1, x2, y2, 320L)) "Scrolled $dir" else "FAILED: Scroll rejected"
            }
            "swipe" -> {
                val dm = resources.displayMetrics
                val x1 = (action.x ?: (dm.widthPixels / 2)).toFloat()
                val y1 = (action.y ?: (dm.heightPixels * 3 / 4)).toFloat()
                val x2 = x1
                val y2 = (dm.heightPixels / 4).toFloat()
                if (performSwipe(x1, y1, x2, y2, 300L)) "Swiped" else "FAILED: Swipe rejected"
            }
            "back" -> if (performGlobalAction(GLOBAL_ACTION_BACK)) "Navigated BACK" else "FAILED: BACK"
            "home" -> if (performGlobalAction(GLOBAL_ACTION_HOME)) "Navigated HOME" else "FAILED: HOME"
            "recents" -> if (performGlobalAction(GLOBAL_ACTION_RECENTS)) "Opened RECENTS" else "FAILED: RECENTS"
            "notifications" -> if (performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)) "Opened NOTIFICATIONS" else "FAILED: NOTIFICATIONS"
            "open_app" -> launchAppByNameOrPackage(action.app ?: "")
            "open_url" -> openUrl(action.text ?: "")
            "copy_text" -> copyTextToClipboard(action.text, snapshot)
            "paste" -> pasteFromClipboard(action.index, snapshot)
            "share_text" -> shareText(action.text, action.app)
            else -> "NOOP: ${action.action}"
        }
    }

    private fun resolvePoint(action: AgentAction, snapshot: ScreenSnapshot): Pair<Int, Int>? {
        action.index?.let { idx ->
            snapshot.elements.firstOrNull { it.index == idx }?.let {
                return it.centerX() to it.centerY()
            }
        }
        if (action.x != null && action.y != null) {
            return action.x to action.y
        }
        return null
    }

    private fun findNodeBySnapshotIndex(index: Int, snapshot: ScreenSnapshot): AccessibilityNodeInfo? {
        val target = snapshot.elements.firstOrNull { it.index == index } ?: return null
        val root = resolveActiveRoot() ?: return null
        var match: AccessibilityNodeInfo? = null

        fun search(node: AccessibilityNodeInfo?) {
            if (node == null || match != null) return
            val r = Rect()
            node.getBoundsInScreen(r)
            if (r == target.bounds && node.className?.toString() == target.className) {
                match = node
                return
            }
            for (i in 0 until node.childCount) search(node.getChild(i))
        }
        search(root)
        return match
    }

    private fun findFocusedOrFirstEditable(root: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        if (root == null) return null
        root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.let { focused ->
            if (focused.isEditable || focused.className?.toString()?.contains("EditText") == true) {
                return focused
            }
        }
        var fallback: AccessibilityNodeInfo? = null
        fun walk(node: AccessibilityNodeInfo?) {
            if (node == null) return
            val isEdit = node.isEditable || node.className?.toString()?.contains("EditText") == true
            if (isEdit && node.isFocused) {
                fallback = node
                return
            }
            if (isEdit && fallback == null) fallback = node
            for (i in 0 until node.childCount) walk(node.getChild(i))
        }
        walk(root)
        return fallback
    }

    private fun launchAppByNameOrPackage(query: String): String {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return "FAILED: Empty app name"
        val pm = packageManager

        pm.getLaunchIntentForPackage(query.trim())?.let { intent ->
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(intent)
            return "Opened package $query"
        }

        val mainIntent = Intent(Intent.ACTION_MAIN, null).addCategory(Intent.CATEGORY_LAUNCHER)
        val apps = pm.queryIntentActivities(mainIntent, PackageManager.MATCH_ALL)
        val matched = apps.firstOrNull {
            it.loadLabel(pm).toString().trim().lowercase() == q
        } ?: apps.firstOrNull {
            val label = it.loadLabel(pm).toString().trim().lowercase()
            label.startsWith("$q ") || label.endsWith(" $q")
        } ?: apps.firstOrNull {
            it.activityInfo.packageName.lowercase() == q
        } ?: return "FAILED: App '$query' is not installed on this device"

        val launch = pm.getLaunchIntentForPackage(matched.activityInfo.packageName)
            ?: return "FAILED: Cannot launch ${matched.activityInfo.packageName}"
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(launch)
        return "Opened ${matched.loadLabel(pm)}"
    }

    private fun openUrl(rawUrl: String): String {
        val trimmed = rawUrl.trim()
        if (trimmed.isEmpty()) return "FAILED: Empty URL"
        val normalized = if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
            trimmed
        } else {
            "https://$trimmed"
        }
        return runCatching {
            val intent = Intent(Intent.ACTION_VIEW, android.net.Uri.parse(normalized)).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            startActivity(intent)
            "Opened URL $normalized"
        }.getOrElse { "FAILED: Could not open URL $normalized (${it.message})" }
    }

    private fun copyTextToClipboard(explicitText: String?, snapshot: ScreenSnapshot): String {
        val textToCopy = explicitText?.trim().takeIf { !it.isNullOrEmpty() }
            ?: snapshot.elements
                .filter { !it.editable && !it.isPassword && it.text.length > 20 }
                .maxByOrNull { it.text.length }
                ?.text
            ?: return "FAILED: No text provided or found on screen to copy"

        lastCopiedText = textToCopy
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        cm.setPrimaryClip(ClipData.newPlainText("FRIDAY Output", textToCopy))
        return "Copied ${textToCopy.length} chars to clipboard"
    }

    private suspend fun setTextOnTarget(targetIdx: Int?, snapshot: ScreenSnapshot, textToSet: String): String {
        var node = if (targetIdx != null) {
            findNodeBySnapshotIndex(targetIdx, snapshot)
        } else {
            findFocusedOrFirstEditable(resolveActiveRoot())
        }

        if (node != null && node.isEditable) {
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, textToSet)
            }
            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                return "Typed \"$textToSet\""
            }
        }

        // Compose / WebView fallback: tap the target or input-like element first to focus & reveal editable node
        val tapTarget = targetIdx?.let { idx -> snapshot.elements.firstOrNull { it.index == idx } }
            ?: snapshot.elements.firstOrNull { el ->
                val label = "${el.text} ${el.contentDesc} ${el.viewId}".lowercase()
                el.editable || (el.clickable && listOf("message", "ask", "prompt", "reply", "compose", "search", "type").any { label.contains(it) })
            }
        if (tapTarget != null) {
            performTap(tapTarget.centerX().toFloat(), tapTarget.centerY().toFloat(), 60L)
            var activeRoot: AccessibilityNodeInfo? = null
            for (attempt in 1..4) {
                delay(350L)
                activeRoot = resolveActiveRoot()
                node = activeRoot?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
                    ?: findFocusedOrFirstEditable(activeRoot)
                if (node != null) break
            }
            if (node != null) {
                val args = Bundle().apply {
                    putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, textToSet)
                }
                node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                    return "Typed \"$textToSet\""
                }
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("FRIDAY Input", textToSet))
                if (node.performAction(AccessibilityNodeInfo.ACTION_PASTE)) {
                    return "Typed (via paste) \"$textToSet\""
                }
            }
        }
        return "FAILED: No editable field found"
    }

    private suspend fun pasteFromClipboard(targetIdx: Int?, snapshot: ScreenSnapshot): String {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val sysClip = runCatching {
            cm.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
        }.getOrDefault("")
        val clipText = sysClip.ifBlank { lastCopiedText }
        if (clipText.isBlank()) return "FAILED: Clipboard is empty"

        val node = if (targetIdx != null) {
            findNodeBySnapshotIndex(targetIdx, snapshot)
        } else {
            findFocusedOrFirstEditable(resolveActiveRoot())
        }
        if (node != null && node.isEditable) {
            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            if (node.performAction(AccessibilityNodeInfo.ACTION_PASTE)) {
                return "Pasted ${clipText.length} chars from clipboard"
            }
        }
        return setTextOnTarget(targetIdx, snapshot, clipText)
    }

    private fun shareText(explicitText: String?, targetApp: String?): String {
        val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        val sysClip = runCatching {
            cm.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
        }.getOrDefault("")
        val textToShare = explicitText?.trim().takeIf { !it.isNullOrEmpty() }
            ?: sysClip.ifBlank { lastCopiedText }
        if (textToShare.isBlank()) return "FAILED: No text or clipboard content to share"

        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, textToShare)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (!targetApp.isNullOrBlank()) {
            val q = targetApp.trim().lowercase()
            val pm = packageManager
            val mainIntent = Intent(Intent.ACTION_MAIN, null).addCategory(Intent.CATEGORY_LAUNCHER)
            val pkg = pm.queryIntentActivities(mainIntent, PackageManager.MATCH_ALL)
                .firstOrNull {
                    it.loadLabel(pm).toString().trim().lowercase() == q ||
                        it.activityInfo.packageName.lowercase() == q
                }?.activityInfo?.packageName
            if (pkg != null) intent.setPackage(pkg)
        }
        return runCatching {
            val chooser = if (intent.`package` == null) {
                Intent.createChooser(intent, "Share via FRIDAY").apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
            } else intent
            startActivity(chooser)
            "Opened share for ${textToShare.length} chars"
        }.getOrElse { "FAILED: Share failed: ${it.message}" }
    }

    private suspend fun performTap(x: Float, y: Float, durationMs: Long): Boolean {
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGestureAsync(gesture)
    }

    private suspend fun performSwipe(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long): Boolean {
        val path = Path().apply {
            moveTo(x1, y1)
            lineTo(x2, y2)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGestureAsync(gesture)
    }

    private suspend fun dispatchGestureAsync(gesture: GestureDescription): Boolean =
        suspendCancellableCoroutine { cont ->
            val ok = dispatchGesture(gesture, object : GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription?) {
                    if (cont.isActive) cont.resume(true)
                }

                override fun onCancelled(gestureDescription: GestureDescription?) {
                    if (cont.isActive) cont.resume(false)
                }
            }, null)
            if (!ok && cont.isActive) cont.resume(false)
        }
}
