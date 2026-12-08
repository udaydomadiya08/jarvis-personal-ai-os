package com.jarvis.mobileagent

import android.Manifest
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.util.Locale

class FridayWakeService : Service() {

    companion object {
        const val CHANNEL_ID = "friday_wake_channel"
        const val NOTIFICATION_ID = 1003
        const val PREFS_NAME = "jarvis_agent_prefs"

        @Volatile
        var isAwake: Boolean = false
            private set

        @Volatile
        var activePersona: String = "FRIDAY"
            private set

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var wakeStatusText: String = "Sleeping (say \"Hey JARVIS\" or \"Hey FRIDAY\")"
            private set

        fun isEnabled(context: Context): Boolean {
            return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean("wake_enabled", true)
        }

        fun setEnabled(context: Context, enabled: Boolean) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean("wake_enabled", enabled)
                .apply()
            if (enabled) {
                startIfPermitted(context)
            } else {
                context.stopService(Intent(context, FridayWakeService::class.java))
            }
        }

        fun startIfPermitted(context: Context) {
            if (!isEnabled(context)) return
            val hasMic = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (!hasMic) return
            runCatching {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, FridayWakeService::class.java)
                )
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    @Volatile
    private var isSpeakingTts = false
    private var isExecutingCommand = false
    private var destroyed = false
    private var pendingApprovalDeferred: CompletableDeferred<Boolean>? = null
    private val sessionTurns = mutableListOf<String>()
    private var lastCapturedOutput: String = ""

    private val wakeRegex = Regex(
        "\\b(?:hey|hi|ok|okay|yo|hello|a)[\\s,]*(friday|jarv[ieaou]s|jervis|darvis|jarbus|darby)\\b",
        RegexOption.IGNORE_CASE
    )
    private val sleepRegex = Regex(
        "\\b(?:bye|by|buy|bi|goodbye|good\\s+bye|sleep|go\\s+to\\s+sleep|stop\\s+listening|standby)\\b[\\s,]*(friday|jarv[ieaou]s|jervis|darvis|jarbus|darby|jeremy)?\\b",
        RegexOption.IGNORE_CASE
    )
    private val uiActionRegex = Regex(
        "\\b(open|launch|whatsapp|gmail|mail|chatgpt|claude|gemini|youtube|chrome|spotify|instagram|snapchat|telegram|send|email|message|tap|click|scroll|swipe|screen|screenshot|play|pause|resume|call|dial|alarm|timer|camera|settings|flashlight|wifi|bluetooth|turn\\s+on|turn\\s+off|share|paste|copy)\\b",
        RegexOption.IGNORE_CASE
    )

    private var wakeLock: PowerManager.WakeLock? = null
    private var pendingGoalAfterUnlock: String? = null
    @Volatile
    private var lastRecognizerActivityAt: Long = System.currentTimeMillis()

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_OFF -> {
                    Log.i("FridayWakeService", "Screen OFF — keeping CPU wake lock & re-arming recognizer")
                    if (!isExecutingCommand && !isSpeakingTts) {
                        scheduleRestart(900L)
                    }
                }
                Intent.ACTION_USER_PRESENT -> {
                    val queued = pendingGoalAfterUnlock
                    pendingGoalAfterUnlock = null
                    if (!queued.isNullOrBlank() && !isExecutingCommand) {
                        Log.i("FridayWakeService", "Unlocked — executing deferred goal: $queued")
                        executeVoiceGoal(queued)
                    }
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        startForeground(NOTIFICATION_ID, buildNotification())
        runCatching {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FRIDAY::WakeServiceLock").apply {
                setReferenceCounted(false)
                acquire()
            }
        }
        runCatching {
            val filter = IntentFilter().apply {
                addAction(Intent.ACTION_SCREEN_OFF)
                addAction(Intent.ACTION_SCREEN_ON)
                addAction(Intent.ACTION_USER_PRESENT)
            }
            registerReceiver(screenReceiver, filter)
        }
        tts = TextToSpeech(this) { status ->
            if (status == TextToSpeech.SUCCESS) {
                tts?.language = Locale.US
                tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) {
                        isSpeakingTts = true
                    }
                    override fun onDone(utteranceId: String?) {
                        isSpeakingTts = false
                        if (!isExecutingCommand && pendingApprovalDeferred == null) {
                            mainHandler.post { scheduleRestart(450L) }
                        }
                    }
                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) {
                        isSpeakingTts = false
                    }
                })
                ttsReady = true
            }
        }
        mainHandler.post { initAndStartListening() }
        scope.launch {
            while (!destroyed) {
                delay(12_000L)
                if (!destroyed && isEnabled(this@FridayWakeService) && !isExecutingCommand &&
                    !isSpeakingTts && !isMusicPlaying() &&
                    (System.currentTimeMillis() - lastRecognizerActivityAt > 25_000L)
                ) {
                    Log.i("FridayWakeService", "Watchdog recovering idle recognizer")
                    lastRecognizerActivityAt = System.currentTimeMillis()
                    mainHandler.post { initAndStartListening() }
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!isEnabled(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    override fun onDestroy() {
        destroyed = true
        isRunning = false
        isAwake = false
        pendingGoalAfterUnlock = null
        runCatching { unregisterReceiver(screenReceiver) }
        runCatching {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        }
        wakeLock = null
        mainHandler.post {
            runCatching { recognizer?.destroy() }
            recognizer = null
        }
        runCatching { tts?.shutdown() }
        scope.cancel()
        wakeStatusText = "FRIDAY Wake: Off"
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun speak(text: String) {
        if (!ttsReady || text.isBlank()) return
        isSpeakingTts = true
        mainHandler.post { runCatching { recognizer?.cancel() } }
        runCatching {
            tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "friday_${System.currentTimeMillis()}")
        }.onFailure {
            isSpeakingTts = false
        }
    }

    private fun sanitizeSpeechSummary(lastMsg: String, capturedOutput: String): String {
        var candidate = capturedOutput.trim()
        if (candidate.isNotBlank()) {
            // Unwrap JSON if an AI/app output happened to be JSON
            if (candidate.startsWith("{") && candidate.endsWith("}")) {
                candidate = runCatching {
                    val obj = org.json.JSONObject(candidate)
                    if (obj.has("error")) {
                        "Sorry, I ran into an error completing that request."
                    } else {
                        listOf("reply", "answer", "summary", "output", "text", "message", "reason")
                            .firstNotNullOfOrNull { k -> obj.optString(k).trim().takeIf { it.isNotEmpty() } }
                            ?: "Done."
                    }
                }.getOrDefault("Done.")
            }
            val cleaned = candidate
                .replace(Regex("```[\\s\\S]*?```"), " ")
                .replace(Regex("\\{[\\s\\S]*?\\}"), " ")
                .replace(Regex("https?://\\S+"), " ")
                .replace(Regex("[*_`#{}\\[\\]]+"), " ")
                .replace(Regex("\\s+"), " ")
                .trim()
            return (cleaned.ifBlank { "Done." }).take(280)
        }
        val lower = lastMsg.lowercase(Locale.US)
        return when {
            lower.contains("429") || lower.contains("rate limit") || lower.contains("quota") ->
                "Sorry, I hit an AI rate limit. Try again in a moment."
            lower.startsWith("ai error:") || lower.startsWith("error:") || lower.startsWith("failed:") ->
                "Sorry, I couldn't complete that step."
            lower.startsWith("reached max step") ->
                "I stopped after reaching the step limit."
            lastMsg.startsWith("COMPLETED:", ignoreCase = true) -> {
                val msg = lastMsg.substringAfter(":").trim()
                    .replace(Regex("\\{[\\s\\S]*?\\}"), " ")
                    .replace(Regex("[*_`#{}\\[\\]]+"), " ")
                    .replace(Regex("\\s+"), " ")
                    .trim()
                (msg.ifBlank { "Done." }).take(180)
            }
            else -> "Done."
        }
    }

    private fun buildNotification(): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "FRIDAY Wake Word",
                NotificationManager.IMPORTANCE_MIN
            ).apply {
                description = "Listens for Hey FRIDAY / Bye FRIDAY"
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }
        val pi = PendingIntent.getActivity(
            this,
            2,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("JARVIS & FRIDAY Voice Wake")
            .setContentText(
                if (isAwake) "$activePersona Awake — say 'Bye $activePersona' to sleep"
                else "Sleeping — say 'Hey JARVIS' or 'Hey FRIDAY'"
            )
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(pi)
            .build()
    }

    private fun refreshNotification() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildNotification())
    }

    private fun initAndStartListening() {
        if (destroyed || !isEnabled(this)) return
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            wakeStatusText = "FRIDAY Wake: SpeechRecognizer unavailable"
            return
        }
        runCatching { recognizer?.destroy() }
        recognizer = SpeechRecognizer.createSpeechRecognizer(this).apply {
            setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    lastRecognizerActivityAt = System.currentTimeMillis()
                }
                override fun onBeginningOfSpeech() {
                    lastRecognizerActivityAt = System.currentTimeMillis()
                }
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {
                    lastRecognizerActivityAt = System.currentTimeMillis()
                }
                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}

                override fun onError(error: Int) {
                    lastRecognizerActivityAt = System.currentTimeMillis()
                    val deferred = pendingApprovalDeferred
                    if (deferred != null && !deferred.isCompleted) {
                        deferred.complete(false)
                        return
                    }
                    val needsRebuild = error == SpeechRecognizer.ERROR_CLIENT ||
                        error == SpeechRecognizer.ERROR_AUDIO ||
                        error == SpeechRecognizer.ERROR_SERVER ||
                        error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                    if (needsRebuild) {
                        mainHandler.removeCallbacksAndMessages(null)
                        mainHandler.postDelayed({ initAndStartListening() }, 1800L)
                    } else {
                        scheduleRestart(1500L)
                    }
                }

                override fun onResults(results: Bundle?) {
                    lastRecognizerActivityAt = System.currentTimeMillis()
                    val spoken = results
                        ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        ?.firstOrNull()
                        ?.trim()
                        .orEmpty()
                    val deferred = pendingApprovalDeferred
                    if (deferred != null && !deferred.isCompleted) {
                        val lower = spoken.lowercase(Locale.US)
                        val approved = Regex("\\b(yes|yeah|yep|ok|okay|confirm|approve|go ahead|send|do it)\\b")
                            .containsMatchIn(lower)
                        deferred.complete(approved)
                        return
                    }
                    if (spoken.isNotEmpty()) {
                        handleHeardSpeech(spoken)
                    }
                    scheduleRestart(350L)
                }
            })
        }
        startListeningOnce()
    }

    private fun isMusicPlaying(): Boolean {
        return runCatching {
            val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
            am.isMusicActive && am.getStreamVolume(AudioManager.STREAM_MUSIC) > 0
        }.getOrDefault(false)
    }

    private fun startListeningOnce() {
        if (destroyed || !isEnabled(this) || isExecutingCommand) return
        if (isSpeakingTts || tts?.isSpeaking == true) {
            scheduleRestart(600L)
            return
        }
        // Never steal audio focus from audible music/YouTube while sleeping in standby
        if (!isAwake && isMusicPlaying()) {
            scheduleRestart(3000L)
            return
        }
        lastRecognizerActivityAt = System.currentTimeMillis()
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
        }
        runCatching { recognizer?.startListening(intent) }
            .onFailure { scheduleRestart(1000L) }
    }

    private fun scheduleRestart(delayMs: Long) {
        if (destroyed || !isEnabled(this)) return
        mainHandler.removeCallbacksAndMessages(null)
        mainHandler.postDelayed({ startListeningOnce() }, delayMs)
    }

    private fun personaFromMatch(target: String): String {
        return if (target.contains("friday", ignoreCase = true)) "FRIDAY" else "JARVIS"
    }

    private fun handleHeardSpeech(spoken: String) {
        val lower = spoken.lowercase(Locale.US).trim()

        // Sleep only when currently awake (or explicitly addressed by name while awake)
        if (isAwake && sleepRegex.containsMatchIn(lower)) {
            val sleptPersona = activePersona
            isAwake = false
            pendingGoalAfterUnlock = null
            sessionTurns.clear()
            lastCapturedOutput = ""
            wakeStatusText = "Sleeping (say \"Hey JARVIS\" or \"Hey FRIDAY\")"
            refreshNotification()
            Log.i("FridayWakeService", "Sleep command heard ($sleptPersona): $spoken")
            speak("Standing by.")
            return
        }

        val wakeMatch = wakeRegex.find(lower)
        if (!isAwake) {
            // Standby: strictly ignore everything until explicit wake phrase ("Hey JARVIS" or "Hey FRIDAY")
            if (wakeMatch != null) {
                activePersona = personaFromMatch(wakeMatch.groupValues.getOrElse(1) { "FRIDAY" })
                isAwake = true
                wakeStatusText = "$activePersona AWAKE (say \"Bye $activePersona\" to sleep)"
                refreshNotification()
                val trailingGoal = spoken.substring(wakeMatch.range.last + 1).trim(' ', ',', '.', '!')
                Log.i("FridayWakeService", "Wake heard ($activePersona): $spoken (goal='$trailingGoal')")
                if (trailingGoal.length >= 3) {
                    executeVoiceGoal(trailingGoal)
                } else {
                    speak("Yes, $activePersona listening.")
                }
            }
            return
        }

        // Already awake: allow seamless persona switch ("Hey JARVIS" / "Hey FRIDAY") or run command
        if (wakeMatch != null) {
            val nextPersona = personaFromMatch(wakeMatch.groupValues.getOrElse(1) { activePersona })
            val switched = nextPersona != activePersona
            activePersona = nextPersona
            wakeStatusText = "$activePersona AWAKE (say \"Bye $activePersona\" to sleep)"
            refreshNotification()
            val trailingGoal = spoken.substring(wakeMatch.range.last + 1).trim(' ', ',', '.', '!')
            if (trailingGoal.length >= 3) {
                executeVoiceGoal(trailingGoal)
            } else if (switched) {
                speak("Yes, $activePersona listening.")
            } else {
                speak("Listening.")
            }
            return
        }

        val clean = wakeRegex.replace(spoken, "").trim(' ', ',', '.', '!')
        if (clean.length >= 3) {
            executeVoiceGoal(clean)
        }
    }

    @Suppress("DEPRECATION")
    private fun wakeDisplayBriefly() {
        runCatching {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            if (!pm.isInteractive) {
                val screenLock = pm.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP,
                    "FRIDAY::ScreenWake"
                )
                screenLock.acquire(6000L)
            }
        }
    }

    private fun executeVoiceGoal(goal: String) {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
        val needsUi = uiActionRegex.containsMatchIn(goal)

        isExecutingCommand = true
        wakeStatusText = "FRIDAY Running: $goal"
        scope.launch {
            try {
                val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val config = ProviderConfig(
                    geminiKey = prefs.getString("gemini_key", "") ?: "",
                    groqKey = prefs.getString("groq_key", "") ?: "",
                    openRouterKey = prefs.getString("openrouter_key", "") ?: "",
                    localEndpoint = prefs.getString("local_endpoint", "http://127.0.0.1:8789/plan")
                        ?: "http://127.0.0.1:8789/plan"
                )
                val sessionContext = buildString {
                    if (sessionTurns.isNotEmpty()) {
                        appendLine("Recent conversation turns:")
                        sessionTurns.takeLast(6).forEach { appendLine("- $it") }
                    }
                    if (lastCapturedOutput.isNotBlank()) {
                        appendLine("Last captured output (available on clipboard too):")
                        appendLine(lastCapturedOutput.take(1500))
                    }
                }.trim()

                // Pure voice Q&A answers directly over TTS even when screen is OFF or locked
                if (!needsUi) {
                    val replyRes = LlmClient.answerVoiceQuery(goal, config, sessionContext, persona = activePersona)
                    val replyText = replyRes.getOrElse {
                        "Sorry, I couldn't reach the AI service right now."
                    }
                    sessionTurns.add("User: $goal -> $replyText")
                    if (sessionTurns.size > 10) sessionTurns.removeAt(0)
                    speak(sanitizeSpeechSummary(replyText, replyText))
                    return@launch
                }

                // UI / App actions: wake display first if screen is off
                if (!pm.isInteractive) {
                    wakeDisplayBriefly()
                    delay(450L)
                }
                if (km.isDeviceLocked) {
                    pendingGoalAfterUnlock = goal
                    speak("Screen is locked. Unlock your phone and I will run that right away.")
                    return@launch
                }

                if (JarvisAccessibilityService.instance == null) {
                    speak("Accessibility is off. Please enable FRIDAY.")
                    return@launch
                }

                var lastMsg = "Done."
                var capturedOutput = ""
                val runner = AgentRunner(
                    onLog = { msg -> lastMsg = msg },
                    onRequestApproval = { reason -> requestVoiceApproval(reason) },
                    onOutputCaptured = { out ->
                        capturedOutput = out
                        lastCapturedOutput = out
                    }
                )
                runner.runTask(goal, config, sessionContext)
                if (capturedOutput.isNotBlank()) {
                    sessionTurns.add("User: $goal -> Output: ${capturedOutput.take(220)}")
                } else {
                    sessionTurns.add("User: $goal -> $lastMsg")
                }
                if (sessionTurns.size > 10) sessionTurns.removeAt(0)
                val spokenReply = sanitizeSpeechSummary(lastMsg, capturedOutput)
                speak(spokenReply)
            } finally {
                isExecutingCommand = false
                wakeStatusText = if (isAwake) {
                    "$activePersona AWAKE (say \"Bye $activePersona\" to sleep)"
                } else {
                    "Sleeping (say \"Hey JARVIS\" or \"Hey FRIDAY\")"
                }
                scheduleRestart(if (isSpeakingTts) 1200L else 800L)
            }
        }
    }

    private suspend fun requestVoiceApproval(reason: String): Boolean {
        val deferred = CompletableDeferred<Boolean>()
        pendingApprovalDeferred = deferred
        speak("Approval needed: $reason. Say yes to confirm, or no to cancel.")
        delay(2800L)
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
        }
        runCatching { recognizer?.startListening(intent) }
            .onFailure { if (!deferred.isCompleted) deferred.complete(false) }
        val result = withTimeoutOrNull(12000L) { deferred.await() } ?: false
        pendingApprovalDeferred = null
        return result
    }
}
