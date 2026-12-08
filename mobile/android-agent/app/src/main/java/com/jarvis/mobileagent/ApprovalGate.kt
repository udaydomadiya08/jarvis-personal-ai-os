package com.jarvis.mobileagent

object ApprovalGate {
    private val SENSITIVE_PACKAGES = setOf(
        "com.google.android.apps.nbu.paisa.user", // GPay
        "com.phonepe.app",
        "net.one97.paytm",
        "in.org.npci.upiapp",
        "com.whatsapp.payments",
        "com.android.vending",
        "com.samsung.android.spay",
        "com.samsung.android.samsungpass",
        "com.google.android.apps.authenticator2",
        "com.authy.authy",
        "com.x8bit.bitwarden",
        "com.onepassword.android",
        "com.lastpass.lpandroid",
        "com.binance.dev",
        "com.coinbase.android",
        "io.metamask"
    )

    private val AI_ASSISTANT_PACKAGES = setOf(
        "com.openai.chatgpt",
        "com.anthropic.claude",
        "com.google.android.apps.bard"
    )

    private val SENSITIVE_KEYWORDS = listOf(
        "send", "pay", "transfer", "upi", "pin", "otp", "verification code",
        "passcode", "cvv", "delete", "uninstall", "erase", "format", "remove",
        "confirm payment", "place order", "checkout", "allow", "grant",
        "submit", "install", "factory reset", "device admin", "accessibility", "export"
    )

    fun isSensitivePackage(packageName: String): Boolean {
        val lower = packageName.lowercase()
        return SENSITIVE_PACKAGES.contains(lower) ||
            lower.contains("bank") ||
            lower.contains("wallet") ||
            lower.contains("upi") ||
            lower.contains("pay") ||
            lower.contains("authenticator") ||
            lower.contains("1password") ||
            lower.contains("bitwarden")
    }

    fun requiresUserApproval(action: AgentAction, snapshot: ScreenSnapshot): String? {
        if (snapshot.isSensitivePackage) {
            return "Sensitive banking/payment app detected (${snapshot.packageName})."
        }
        val act = action.action.lowercase()
        if (act == "share_text") {
            return "Share text via ${action.app ?: "system share sheet"}."
        }
        if (act !in setOf("tap", "double_tap", "long_press", "type")) {
            return null
        }
        val target = action.index?.let { idx -> snapshot.elements.firstOrNull { it.index == idx } }
        if (target?.isPassword == true) {
            return "Target is a password input field."
        }
        val combinedLabel = buildString {
            append(target?.text ?: "")
            append(" ")
            append(target?.contentDesc ?: "")
            append(" ")
            append(target?.viewId ?: "")
            append(" ")
            append(action.text ?: "")
        }.lowercase()

        val inAiApp = AI_ASSISTANT_PACKAGES.contains(snapshot.packageName.lowercase())
        val matched = SENSITIVE_KEYWORDS.firstOrNull { kw ->
            if (inAiApp && (kw == "send" || kw == "submit")) return@firstOrNull false
            Regex("\\b${Regex.escape(kw)}\\b").containsMatchIn(combinedLabel)
        }
        return matched?.let { "Sensitive action detected (\"$it\") on \"${target?.text?.ifBlank { target.contentDesc } ?: action.action}\"." }
    }
}
