package com.jarvis.mobileagent

import android.graphics.Rect

data class UiElement(
    val index: Int,
    val text: String,
    val contentDesc: String,
    val viewId: String,
    val className: String,
    val bounds: Rect,
    val clickable: Boolean,
    val editable: Boolean,
    val scrollable: Boolean,
    val isPassword: Boolean
) {
    fun centerX(): Int = bounds.centerX()
    fun centerY(): Int = bounds.centerY()

    fun toPromptLine(): String {
        val flags = buildList {
            if (clickable) add("click")
            if (editable) add("edit")
            if (scrollable) add("scroll")
            if (isPassword) add("PASSWORD")
        }.joinToString(",")
        val maxLen = if (!clickable && !editable && text.length > 80) 600 else 80
        val label = when {
            isPassword -> "[REDACTED_PASSWORD]"
            text.isNotBlank() && contentDesc.isNotBlank() -> "$text ($contentDesc)"
            text.isNotBlank() -> text
            contentDesc.isNotBlank() -> contentDesc
            viewId.isNotBlank() -> "#$viewId"
            else -> className.substringAfterLast('.')
        }.replace("\n", " ").take(maxLen)
        return "[$index] <${className.substringAfterLast('.')}> \"$label\" {$flags} @(${centerX()},${centerY()})"
    }
}

data class ScreenSnapshot(
    val packageName: String,
    val elements: List<UiElement>,
    val isSensitivePackage: Boolean,
    val hasPasswordField: Boolean,
    val installedApps: List<String> = emptyList()
) {
    fun toPromptText(): String {
        val showApps = installedApps.isNotEmpty() &&
            (packageName == "com.jarvis.mobileagent" || packageName.contains("launcher"))
        val appsLine = if (showApps) {
            "Installed Apps: ${installedApps.joinToString(", ")}\n"
        } else ""
        val header = "${appsLine}Package: $packageName | Elements: ${elements.size}"
        val body = elements.joinToString("\n") { it.toPromptLine() }
        return "$header\n$body"
    }
}

data class AgentAction(
    val thought: String,
    val action: String,
    val index: Int? = null,
    val x: Int? = null,
    val y: Int? = null,
    val text: String? = null,
    val app: String? = null,
    val direction: String? = null,
    val reason: String? = null,
    val output: String? = null
)

data class ProviderConfig(
    val geminiKey: String = "",
    val groqKey: String = "",
    val openRouterKey: String = "",
    val localEndpoint: String = "http://127.0.0.1:8789/plan",
    val maxSteps: Int = 35
)
