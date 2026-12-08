package com.jarvis.mobileagent

import kotlinx.coroutines.delay

class AgentRunner(
    private val onLog: (String) -> Unit,
    private val onRequestApproval: suspend (String) -> Boolean,
    private val onOutputCaptured: (String) -> Unit = {}
) {
    suspend fun runTask(goal: String, config: ProviderConfig, sessionContext: String = "") {
        val service = JarvisAccessibilityService.instance
        if (service == null) {
            onLog("ERROR: Accessibility Service is not enabled.")
            return
        }

        JarvisAccessibilityService.emergencyStopped.set(false)
        val history = mutableListOf<String>()
        onLog("Starting task: \"$goal\" (max ${config.maxSteps} steps)")

        for (step in 1..config.maxSteps) {
            if (JarvisAccessibilityService.emergencyStopped.get()) {
                onLog("STOPPED by user emergency stop.")
                return
            }

            val snapshot = service.dumpScreenSnapshot()
            onLog("Step $step [OBSERVE] ${snapshot.packageName} (${snapshot.elements.size} UI nodes)")

            if (snapshot.isSensitivePackage) {
                onLog("BLOCKED: Sensitive app (${snapshot.packageName}) detected. Stopping autonomous control.")
                return
            }

            val decisionResult = LlmClient.decideNextAction(goal, snapshot, history, config, sessionContext)
            if (decisionResult.isFailure) {
                onLog("AI ERROR: ${decisionResult.exceptionOrNull()?.message}")
                return
            }

            val (provider, action) = decisionResult.getOrThrow()
            onLog("Step $step [$provider] ${action.action} — ${action.thought}")

            when (action.action.lowercase()) {
                "done" -> {
                    val out = action.output?.trim().orEmpty()
                    if (out.isNotEmpty()) {
                        JarvisAccessibilityService.lastCopiedText = out
                        onOutputCaptured(out)
                    }
                    onLog("COMPLETED: ${action.reason ?: action.thought}")
                    return
                }
                "fail" -> {
                    onLog("FAILED: ${action.reason ?: action.thought}")
                    return
                }
                "wait" -> {
                    history.add("Step $step: waited for UI/AI response")
                    delay(2500)
                    continue
                }
            }

            val approvalReason = ApprovalGate.requiresUserApproval(action, snapshot)
            if (approvalReason != null) {
                onLog("APPROVAL REQUIRED: $approvalReason")
                val approved = onRequestApproval(approvalReason)
                if (!approved) {
                    onLog("DENIED by user. Aborting task safely.")
                    return
                }
                onLog("APPROVED by user.")
            }

            val execResult = service.executeAction(action, snapshot)
            if (action.action.equals("copy_text", ignoreCase = true) && !action.text.isNullOrBlank()) {
                onOutputCaptured(action.text)
            }
            onLog("Step $step [EXECUTE] $execResult")
            history.add("Step $step: ${action.action} -> $execResult")

            delay(if (action.action.lowercase() in setOf("open_app", "open_url")) 1800L else 900L)
        }

        onLog("Reached max step limit (${config.maxSteps}). Stopped.")
    }
}
