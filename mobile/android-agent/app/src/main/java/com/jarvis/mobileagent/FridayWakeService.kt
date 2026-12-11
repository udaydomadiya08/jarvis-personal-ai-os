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
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.net.wifi.WifiManager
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
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.UUID
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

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
        var wakeStatusText: String = "Sleeping (say \"Hey SUNDAY\" or \"Hey FRIDAY\")"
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

        fun scheduleServiceRestart(context: Context, delayMs: Long = 900L) {
            if (!isEnabled(context)) return
            runCatching {
                val intent = Intent(context, FridayWakeService::class.java)
                val pi = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    PendingIntent.getForegroundService(
                        context,
                        77,
                        intent,
                        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                    )
                } else {
                    PendingIntent.getService(
                        context,
                        77,
                        intent,
                        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                    )
                }
                val am = context.getSystemService(Context.ALARM_SERVICE) as android.app.AlarmManager
                am.setAndAllowWhileIdle(
                    android.app.AlarmManager.ELAPSED_REALTIME_WAKEUP,
                    android.os.SystemClock.elapsedRealtime() + delayMs,
                    pi
                )
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var recognizer: SpeechRecognizer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var activeMediaPlayer: MediaPlayer? = null
    @Volatile
    private var isSpeakingTts = false
    @Volatile
    private var speechGeneration: Long = 0L
    @Volatile
    private var lastTtsEndedAt: Long = 0L
    @Volatile
    private var isExecutingCommand = false
    @Volatile
    private var usingAudioRecordVad = false
    private var activeExecutionJob: Job? = null
    private var continuousVadJob: Job? = null
    private var destroyed = false
    private var pendingApprovalDeferred: CompletableDeferred<Boolean>? = null
    private val sessionTurns = mutableListOf<String>()
    private var lastCapturedOutput: String = ""

    private val wakeRegex = Regex(
        "\\b(?:hey|hi|ok|okay|yo|hello|have|a)[\\s,]+(fr[ie]+d+a+y|hriday|frieda|riday|frija|sun[\\s-]?day|sanday|sunde|sundae|son[\\s-]?day)\\b",
        RegexOption.IGNORE_CASE
    )
    private val bixbyRegex = Regex(
        "\\b(?:(?:hey|hi|ok|okay|yo|hello|e|a)[\\s,.-]+)?(?:[bmvp]ixb[yei]?|[bm]ix[\\s,-]?[bm]e|bigsby|big\\s*b|bicksby|b[\\s,.-]*x[\\s,.-]*b)\\b",
        RegexOption.IGNORE_CASE
    )
    private val sleepRegex = Regex(
        "\\b(?:(?:bye|by|buy|bi|my|goodbye|good\\s*bye|goodnight)[\\s,]+(?:fr[ie]+d+a+y|hriday|frieda|riday|frija|sun[\\s-]?day|sanday|sunde|sundae|son[\\s-]?day)|go\\s+to\\s+sleep|stop\\s+listening|standby|shut\\s*up|shut\\s*off)\\b",
        RegexOption.IGNORE_CASE
    )
    private val uiActionRegex = Regex(
        "\\b(open|launch|whatsapp|gmail|mail|chatgpt|claude|gemini|youtube|chrome|spotify|instagram|snapchat|telegram|send|email|message|tap|click|scroll|swipe|screen|screenshot|play|pause|resume|call|dial|alarm|timer|camera|settings|flashlight|wifi|bluetooth|turn\\s+on|turn\\s+off|share|paste|copy)\\b",
        RegexOption.IGNORE_CASE
    )

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private val isTranscribing = java.util.concurrent.atomic.AtomicBoolean(false)
    @Volatile
    private var liveVoiceClient: LiveVoiceClient? = null
    @Volatile
    private var liveModeActive = false
    @Volatile
    private var bixbyYieldUntil: Long = 0L
    private var pendingGoalAfterUnlock: String? = null
    @Volatile
    private var lastAwakeInteractionAt: Long = 0L
    @Volatile
    private var lastRecognizerActivityAt: Long = System.currentTimeMillis()

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                Intent.ACTION_SCREEN_OFF -> {
                    Log.i("FridayWakeService", "Screen OFF — keeping CPU & Wi-Fi wake locks")
                    runCatching { if (wakeLock?.isHeld == false) wakeLock?.acquire() }
                    runCatching { if (wifiLock?.isHeld == false) wifiLock?.acquire() }
                    if (!usingAudioRecordVad && !isExecutingCommand && !isSpeakingTts) {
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
        val fgOk = runCatching {
            startForeground(NOTIFICATION_ID, buildNotification())
        }.isSuccess
        if (!fgOk) {
            stopSelf()
            return
        }
        isRunning = true
        runCatching {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FRIDAY::WakeServiceLock").apply {
                setReferenceCounted(false)
                acquire()
            }
        }
        runCatching {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wm.createWifiLock(mode, "FRIDAY::WifiWakeLock").apply {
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
                        lastTtsEndedAt = System.currentTimeMillis()
                        if (!usingAudioRecordVad && !isExecutingCommand && pendingApprovalDeferred == null) {
                            mainHandler.post { scheduleRestart(450L) }
                        }
                    }
                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) {
                        isSpeakingTts = false
                        lastTtsEndedAt = System.currentTimeMillis()
                    }
                })
                ttsReady = true
            }
        }
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val hasGroq = !prefs.getString("groq_key", "").isNullOrBlank()
        if (hasGroq) {
            usingAudioRecordVad = true
            continuousVadJob = scope.launch(Dispatchers.IO) {
                runContinuousAudioRecordLoop()
            }
        } else {
            startSpeechRecognizerFallback()
        }
        scope.launch {
            while (!destroyed) {
                delay(10_000L)
                if (isAwake && !isExecutingCommand && !isSpeakingTts &&
                    pendingApprovalDeferred == null &&
                    (System.currentTimeMillis() - lastAwakeInteractionAt > 45_000L)
                ) {
                    isAwake = false
                    pendingGoalAfterUnlock = null
                    sessionTurns.clear()
                    lastCapturedOutput = ""
                    wakeStatusText = "Sleeping (say \"Hey SUNDAY\" or \"Hey FRIDAY\")"
                    refreshNotification()
                    Log.i("FridayWakeService", "Auto-standby after 45s silence")
                }
            }
        }
    }

    private fun startSpeechRecognizerFallback() {
        usingAudioRecordVad = false
        mainHandler.post { initAndStartListening() }
        scope.launch {
            while (!destroyed && !usingAudioRecordVad) {
                delay(12_000L)
                if (!destroyed && !usingAudioRecordVad && isEnabled(this@FridayWakeService) &&
                    !isExecutingCommand && !isSpeakingTts && !isMusicPlaying() &&
                    (System.currentTimeMillis() - lastRecognizerActivityAt > 25_000L)
                ) {
                    Log.i("FridayWakeService", "Watchdog recovering idle recognizer")
                    lastRecognizerActivityAt = System.currentTimeMillis()
                    mainHandler.post { initAndStartListening() }
                }
            }
        }
    }

    @android.annotation.SuppressLint("MissingPermission")
    private suspend fun runContinuousAudioRecordLoop() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val sampleRate = 16000
        val minBuf = AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(4096)

        val frameSize = 1024 // ~64ms @ 16kHz
        val frame = ShortArray(frameSize)
        val preRollCap = 10400 // 0.65s pre-roll so "Hey..." / "Bye..." is never clipped
        val preRoll = ShortArray(preRollCap)
        val speechCap = sampleRate * 9 // max 9s utterance
        val speechBuf = ShortArray(speechCap)

        var initFailures = 0
        while (scope.isActive && !destroyed && isEnabled(this@FridayWakeService)) {
            val yieldRemaining = bixbyYieldUntil - System.currentTimeMillis()
            if (yieldRemaining > 0L) {
                delay(min(yieldRemaining, 1000L))
                continue
            }
            val recorder = runCatching {
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf * 4
                ).takeIf { it.state == AudioRecord.STATE_INITIALIZED }
            }.getOrNull() ?: runCatching {
                AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    minBuf * 4
                ).takeIf { it.state == AudioRecord.STATE_INITIALIZED }
            }.getOrNull()

            if (recorder == null) {
                initFailures++
                if (initFailures >= 3) {
                    Log.w("FridayWakeService", "AudioRecord init failed 3x — falling back to SpeechRecognizer")
                    startSpeechRecognizerFallback()
                    return
                }
                delay(800L)
                continue
            }
            initFailures = 0

            var preRollLen = 0
            var speechLen = 0
            var capturing = false
            var noiseFloor = 160.0
            var speechStartAt = 0L
            var lastSpeechAt = 0L
            var voicedFrames = 0
            var consecutiveReadErrors = 0
            var consecutiveZeroFrames = 0

            Log.i("FridayWakeService", "Continuous AudioRecord VAD started (zero-gap mode)")
            try {
                recorder.startRecording()
                while (scope.isActive && !destroyed && isEnabled(this@FridayWakeService)) {
                    if (System.currentTimeMillis() < bixbyYieldUntil) {
                        Log.i("FridayWakeService", "Releasing mic temporarily for Bixby")
                        break
                    }
                    val read = recorder.read(frame, 0, frameSize)
                    if (read <= 0) {
                        consecutiveReadErrors++
                        if (consecutiveReadErrors >= 25) {
                            Log.w("FridayWakeService", "AudioRecord read error x$consecutiveReadErrors — recreating")
                            break
                        }
                        delay(30L)
                        continue
                    }
                    consecutiveReadErrors = 0
                    val liveClient = liveVoiceClient
                    if (liveModeActive && liveClient != null && isAwake && activePersona == "SUNDAY") {
                        liveClient.sendPcm(frame, read)
                        lastAwakeInteractionAt = System.currentTimeMillis()
                        capturing = false
                        preRollLen = 0
                        speechLen = 0
                        continue
                    }
                    val now = System.currentTimeMillis()
                    if (isSpeakingTts || tts?.isSpeaking == true || activeMediaPlayer?.isPlaying == true ||
                        (isExecutingCommand && pendingApprovalDeferred == null) ||
                        (now - lastTtsEndedAt < 850L)
                    ) {
                        capturing = false
                        preRollLen = 0
                        speechLen = 0
                        consecutiveZeroFrames = 0
                        continue
                    }

                    var sumSq = 0.0
                    for (i in 0 until read) {
                        val v = frame[i].toDouble()
                        sumSq += v * v
                    }
                    val rms = sqrt(sumSq / read)
                    if (rms < 0.01) {
                        consecutiveZeroFrames++
                        if (consecutiveZeroFrames >= 60) {
                            Log.w("FridayWakeService", "AudioRecord silenced (0 RMS x60) — recreating")
                            break
                        }
                    } else {
                        consecutiveZeroFrames = 0
                    }
                    val threshold = max(250.0, min(1100.0, noiseFloor * 2.4))

                    if (!capturing) {
                        if (read >= preRollCap) {
                            System.arraycopy(frame, read - preRollCap, preRoll, 0, preRollCap)
                            preRollLen = preRollCap
                        } else {
                            val overflow = (preRollLen + read) - preRollCap
                            if (overflow > 0 && preRollLen > overflow) {
                                System.arraycopy(preRoll, overflow, preRoll, 0, preRollLen - overflow)
                                preRollLen -= overflow
                            } else if (overflow > 0) {
                                preRollLen = 0
                            }
                            System.arraycopy(frame, 0, preRoll, preRollLen, read)
                            preRollLen += read
                        }

                        if (rms > threshold) {
                            capturing = true
                            voicedFrames = 1
                            speechStartAt = now
                            lastSpeechAt = now
                            speechLen = min(preRollLen, speechCap)
                            if (speechLen > 0) System.arraycopy(preRoll, 0, speechBuf, 0, speechLen)
                            preRollLen = 0
                            val copyLen = min(read, speechCap - speechLen)
                            if (copyLen > 0) {
                                System.arraycopy(frame, 0, speechBuf, speechLen, copyLen)
                                speechLen += copyLen
                            }
                        } else {
                            noiseFloor = (noiseFloor * 0.96) + (rms * 0.04)
                        }
                        continue
                    }

                    val copyLen = min(read, speechCap - speechLen)
                    if (copyLen > 0) {
                        System.arraycopy(frame, 0, speechBuf, speechLen, copyLen)
                        speechLen += copyLen
                    }
                    if (rms > threshold) {
                        lastSpeechAt = now
                        voicedFrames += 1
                    }

                    if (now - lastSpeechAt >= 700L || now - speechStartAt >= 8500L || speechLen >= speechCap) {
                        val totalSamples = speechLen
                        val frames = voicedFrames
                        speechLen = 0
                        voicedFrames = 0
                        capturing = false
                        if (totalSamples >= 6400 && frames >= 4) { // >= 0.40s & >= 4 voiced frames
                            val wavBytes = encodeWavPcm16(speechBuf, totalSamples, sampleRate)
                            val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                            val groqKey = prefs.getString("groq_key", "")?.trim().orEmpty()
                            if (groqKey.isNotEmpty() && isTranscribing.compareAndSet(false, true)) {
                                scope.launch(Dispatchers.IO) {
                                    try {
                                        val transcript = transcribeWavWithGroq(wavBytes, groqKey)
                                        if (!transcript.isNullOrBlank()) {
                                            withContext(Dispatchers.Main) {
                                                handleRecognizedUtterance(transcript)
                                            }
                                        }
                                    } finally {
                                        isTranscribing.set(false)
                                    }
                                }
                            }
                        }
                    }
                }
            } finally {
                runCatching { recorder.stop() }
                runCatching { recorder.release() }
            }
            if (!destroyed && isEnabled(this@FridayWakeService)) {
                delay(350L)
            }
        }
    }

    private fun encodeWavPcm16(samples: ShortArray, count: Int, sampleRate: Int): ByteArray {
        val dataSize = count * 2
        val totalSize = 36 + dataSize
        val out = ByteArrayOutputStream(44 + dataSize)
        fun writeIntLE(v: Int) {
            out.write(v and 0xff)
            out.write((v shr 8) and 0xff)
            out.write((v shr 16) and 0xff)
            out.write((v shr 24) and 0xff)
        }
        fun writeShortLE(v: Int) {
            out.write(v and 0xff)
            out.write((v shr 8) and 0xff)
        }
        out.write("RIFF".toByteArray(Charsets.US_ASCII))
        writeIntLE(totalSize)
        out.write("WAVE".toByteArray(Charsets.US_ASCII))
        out.write("fmt ".toByteArray(Charsets.US_ASCII))
        writeIntLE(16)
        writeShortLE(1)
        writeShortLE(1)
        writeIntLE(sampleRate)
        writeIntLE(sampleRate * 2)
        writeShortLE(2)
        writeShortLE(16)
        out.write("data".toByteArray(Charsets.US_ASCII))
        writeIntLE(dataSize)
        for (i in 0 until count) {
            val s = samples[i].toInt()
            out.write(s and 0xff)
            out.write((s shr 8) and 0xff)
        }
        return out.toByteArray()
    }

    private fun transcribeWavWithGroq(wavBytes: ByteArray, groqKey: String): String? {
        return runCatching {
            val boundary = "----FridayBoundary${UUID.randomUUID().toString().replace("-", "")}"
            val conn = (URL("https://api.groq.com/openai/v1/audio/transcriptions").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 8000
                readTimeout = 12000
                doOutput = true
                setRequestProperty("Authorization", "Bearer $groqKey")
                setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
            }
            BufferedOutputStream(conn.outputStream).use { out ->
                fun writeField(name: String, value: String) {
                    out.write("--$boundary\r\nContent-Disposition: form-data; name=\"$name\"\r\n\r\n$value\r\n".toByteArray())
                }
                writeField("model", "whisper-large-v3-turbo")
                writeField("language", "en")
                writeField("temperature", "0")
                writeField("response_format", "verbose_json")
                out.write("--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"utt.wav\"\r\nContent-Type: audio/wav\r\n\r\n".toByteArray())
                out.write(wavBytes)
                out.write("\r\n--$boundary--\r\n".toByteArray())
            }
            if (conn.responseCode !in 200..299) return@runCatching null
            val raw = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(raw)
            val segments = json.optJSONArray("segments")
            if (segments != null && segments.length() > 0) {
                val seg0 = segments.optJSONObject(0)
                val noSpeech = seg0?.optDouble("no_speech_prob", 0.0) ?: 0.0
                val avgLogProb = seg0?.optDouble("avg_logprob", 0.0) ?: 0.0
                if (noSpeech > 0.6 || avgLogProb < -1.1) {
                    return@runCatching null
                }
            }
            val text = json.optString("text", "").trim()
            val norm = text.lowercase(Locale.US).replace(Regex("[.?!,]+$"), "").trim()
            val hallucinations = setOf(
                "", "thank you", "thanks", "thanks for watching", "thank you for watching",
                "you", "the", "uh", "um", "bye", "okay", "ok", "subtitles by",
                "jarvis, friday", "jarvis friday", "sunday, friday", "sunday friday", "listening", "standing by",
                "yes, jarvis listening", "yes jarvis listening",
                "yes, sunday listening", "yes sunday listening",
                "yes, friday listening", "yes friday listening",
                "jarvis. friday. hey friday. bye friday. hey jarvis. bye jarvis",
                "hey jarvis. hey friday. bye jarvis. bye friday",
                "hey jarvis hey friday bye jarvis bye friday",
                "sunday. friday. hey friday. bye friday. hey sunday. bye sunday",
                "hey sunday. hey friday. bye sunday. bye friday",
                "hey sunday hey friday bye sunday bye friday"
            )
            if (norm in hallucinations || (norm.contains("hey jarvis") && norm.contains("bye jarvis")) ||
                (norm.contains("hey sunday") && norm.contains("bye sunday")) ||
                (norm.contains("hey friday") && norm.contains("bye friday"))
            ) null else text
        }.getOrNull()
    }

    private fun handleRecognizedUtterance(spoken: String) {
        val deferred = pendingApprovalDeferred
        if (deferred != null && !deferred.isCompleted) {
            val lower = spoken.lowercase(Locale.US)
            val approved = Regex("\\b(yes|yeah|yep|ok|okay|confirm|approve|go ahead|send|do it)\\b")
                .containsMatchIn(lower)
            deferred.complete(approved)
            return
        }
        handleHeardSpeech(spoken)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!isEnabled(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (isEnabled(this)) {
            Log.i("FridayWakeService", "Task removed (Recents swipe) — scheduling immediate restart")
            scheduleServiceRestart(applicationContext, 600L)
            startIfPermitted(applicationContext)
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        destroyed = true
        stopLiveSession()
        isRunning = false
        isAwake = false
        pendingGoalAfterUnlock = null
        continuousVadJob?.cancel()
        runCatching { unregisterReceiver(screenReceiver) }
        runCatching {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        }
        wakeLock = null
        runCatching {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        }
        wifiLock = null
        mainHandler.post {
            runCatching { recognizer?.destroy() }
            recognizer = null
        }
        runCatching {
            activeMediaPlayer?.stop()
            activeMediaPlayer?.release()
        }
        activeMediaPlayer = null
        runCatching { tts?.shutdown() }
        scope.cancel()
        wakeStatusText = "FRIDAY Wake: Off"
        super.onDestroy()
        if (isEnabled(this)) {
            Log.w("FridayWakeService", "Unexpected destroy while enabled — auto-restarting")
            scheduleServiceRestart(applicationContext, 900L)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun stopActiveSpeech() {
        speechGeneration++
        isSpeakingTts = false
        runCatching {
            activeMediaPlayer?.stop()
            activeMediaPlayer?.release()
        }
        activeMediaPlayer = null
        runCatching { tts?.stop() }
        lastTtsEndedAt = System.currentTimeMillis()
    }

    private fun speak(
        text: String,
        persona: String = activePersona,
        allowWhileSleeping: Boolean = false
    ) {
        if (text.isBlank()) return
        if (!allowWhileSleeping && !isAwake) return
        stopActiveSpeech()
        val gen = ++speechGeneration
        isSpeakingTts = true
        mainHandler.post { runCatching { recognizer?.cancel() } }

        val useMale = persona.equals("SUNDAY", ignoreCase = true)
        val voiceName = if (useMale) "am_fenrir" else "af_bella"
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val hubUrl = prefs.getString("hub_url", "")?.trim().orEmpty()
        val hubGistUrl = prefs.getString("hub_gist_url", "")?.trim().orEmpty()
        val hubToken = prefs.getString("hub_token", "")?.trim().orEmpty()
        if ((hubUrl.startsWith("https://") || hubGistUrl.startsWith("https://")) && hubToken.isNotEmpty()) {
            scope.launch(Dispatchers.IO) {
                val wav = HubClient.fetchKokoroWav(this@FridayWakeService, text, voice = voiceName)
                withContext(Dispatchers.Main) {
                    if (gen != speechGeneration || (!allowWhileSleeping && !isAwake)) {
                        isSpeakingTts = false
                        return@withContext
                    }
                    if (wav != null && wav.isNotEmpty()) {
                        playWavBytes(wav, fallbackText = text, male = useMale, allowWhileSleeping = allowWhileSleeping)
                    } else {
                        speakWithAndroidTts(text, male = useMale, allowWhileSleeping = allowWhileSleeping)
                    }
                }
            }
            return
        }
        speakWithAndroidTts(text, male = useMale, allowWhileSleeping = allowWhileSleeping)
    }

    private fun playWavBytes(
        wav: ByteArray,
        fallbackText: String,
        male: Boolean,
        allowWhileSleeping: Boolean = false
    ) {
        if (!allowWhileSleeping && !isAwake) {
            isSpeakingTts = false
            return
        }
        val tmpFile = runCatching {
            File(cacheDir, "jarvis_tts_${System.currentTimeMillis()}.wav").also { f ->
                FileOutputStream(f).use { it.write(wav) }
            }
        }.getOrNull()
        if (tmpFile == null) {
            speakWithAndroidTts(fallbackText, male = male, allowWhileSleeping = allowWhileSleeping)
            return
        }
        runCatching {
            activeMediaPlayer?.stop()
            activeMediaPlayer?.release()
            activeMediaPlayer = MediaPlayer().apply {
                setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                setDataSource(tmpFile.absolutePath)
                setOnCompletionListener { mp ->
                    runCatching { mp.release() }
                    if (activeMediaPlayer === mp) activeMediaPlayer = null
                    tmpFile.delete()
                    isSpeakingTts = false
                    lastTtsEndedAt = System.currentTimeMillis()
                    if (!usingAudioRecordVad && !isExecutingCommand && pendingApprovalDeferred == null) {
                        scheduleRestart(450L)
                    }
                }
                setOnErrorListener { mp, _, _ ->
                    runCatching { mp.release() }
                    if (activeMediaPlayer === mp) activeMediaPlayer = null
                    tmpFile.delete()
                    isSpeakingTts = false
                    lastTtsEndedAt = System.currentTimeMillis()
                    true
                }
                prepare()
                start()
            }
        }.onFailure {
            tmpFile.delete()
            speakWithAndroidTts(fallbackText, male = male, allowWhileSleeping = allowWhileSleeping)
        }
    }

    private fun speakWithAndroidTts(
        text: String,
        male: Boolean,
        allowWhileSleeping: Boolean = false
    ) {
        if (!ttsReady || text.isBlank() || (!allowWhileSleeping && !isAwake)) {
            isSpeakingTts = false
            return
        }
        runCatching {
            val engine = tts ?: return@runCatching
            if (male) {
                val maleVoice = engine.voices?.firstOrNull { v ->
                    v.locale.language == "en" && !v.isNetworkConnectionRequired && (
                        v.name.contains("male", ignoreCase = true) ||
                            v.name.contains("-iom", ignoreCase = true) ||
                            v.name.contains("-iol", ignoreCase = true) ||
                            v.name.contains("-tpf", ignoreCase = true) ||
                            v.name.contains("-gba", ignoreCase = true) ||
                            v.name.contains("-sfg", ignoreCase = true)
                        )
                }
                if (maleVoice != null) engine.voice = maleVoice
                engine.setPitch(0.76f)
                engine.setSpeechRate(1.0f)
            } else {
                engine.defaultVoice?.let { engine.voice = it }
                engine.setPitch(1.06f)
                engine.setSpeechRate(1.0f)
            }
            val params = Bundle().apply {
                putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC)
            }
            val rc = engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, "friday_${System.currentTimeMillis()}")
            if (rc != TextToSpeech.SUCCESS) {
                isSpeakingTts = false
                lastTtsEndedAt = System.currentTimeMillis()
            }
        }.onFailure {
            isSpeakingTts = false
            lastTtsEndedAt = System.currentTimeMillis()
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
            .setContentTitle("SUNDAY & FRIDAY Voice Wake")
            .setContentText(
                if (isAwake) "$activePersona Awake — say 'Bye $activePersona' to sleep"
                else "Sleeping — say 'Hey SUNDAY' or 'Hey FRIDAY'"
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
        if (destroyed || !isEnabled(this) || usingAudioRecordVad) return
        mainHandler.removeCallbacksAndMessages(null)
        mainHandler.postDelayed({ startListeningOnce() }, delayMs)
    }

    private fun personaFromMatch(match: MatchResult): String {
        val text = match.value.lowercase(Locale.US)
        return if (Regex("fr[ie]+d+a+y").containsMatchIn(text) || text.contains("hriday") ||
            text.contains("frieda") || text.contains("riday") || text.contains("frija")
        ) {
            "FRIDAY"
        } else {
            "SUNDAY"
        }
    }

    private fun stopLiveSession() {
        liveModeActive = false
        liveVoiceClient?.close()
        liveVoiceClient = null
    }

    private fun tryStartLiveSession() {
        if (destroyed || liveVoiceClient != null || activePersona != "SUNDAY") return
        scope.launch(Dispatchers.IO) {
            val wsUrl = HubClient.getLiveWebSocketUrl(applicationContext) ?: return@launch
            if (destroyed || !isAwake || activePersona != "SUNDAY") return@launch
            val client = LiveVoiceClient(
                wsUrl = wsUrl,
                onReady = {
                    liveModeActive = true
                    wakeStatusText = "SUNDAY LIVE (say \"Bye SUNDAY\" to sleep)"
                    refreshNotification()
                    Log.i("FridayWakeService", "Gemini Live session active on M35")
                },
                onSleepNow = {
                    mainHandler.post {
                        stopLiveSession()
                        isAwake = false
                        wakeStatusText = "Sleeping (say \"Hey SUNDAY\" or \"Hey FRIDAY\")"
                        refreshNotification()
                        speak("Standing by.", persona = "SUNDAY", allowWhileSleeping = true)
                    }
                },
                onSpeakingState = { speaking ->
                    isSpeakingTts = speaking
                    if (!speaking) lastTtsEndedAt = System.currentTimeMillis()
                },
                onFallback = { reason ->
                    Log.w("FridayWakeService", "Gemini Live fallback ($reason) — using Classic Groq/Kokoro")
                    stopLiveSession()
                    if (isAwake) {
                        wakeStatusText = "$activePersona AWAKE (Classic fallback)"
                        refreshNotification()
                    }
                }
            )
            liveVoiceClient = client
            client.connect()
        }
    }

    private fun handOffToBixby(trailingGoal: String) {
        stopLiveSession()
        stopActiveSpeech()
        isAwake = false
        bixbyYieldUntil = System.currentTimeMillis() + 12_000L
        wakeStatusText = "Yielded mic to Bixby (12s)"
        refreshNotification()
        Log.i("FridayWakeService", "Handing off to Bixby (goal='$trailingGoal')")
        mainHandler.postDelayed({
            wakeDisplayBriefly()
            val pm = packageManager
            val voiceIntent = Intent(Intent.ACTION_VOICE_COMMAND).apply {
                setPackage("com.samsung.android.bixby.agent")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                if (trailingGoal.isNotBlank()) {
                    putExtra(android.app.SearchManager.QUERY, trailingGoal)
                    putExtra(Intent.EXTRA_TEXT, trailingGoal)
                }
            }
            val fallbackLaunch = pm.getLaunchIntentForPackage("com.samsung.android.bixby.agent")?.apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                if (trailingGoal.isNotBlank()) {
                    putExtra(android.app.SearchManager.QUERY, trailingGoal)
                    putExtra(Intent.EXTRA_TEXT, trailingGoal)
                }
            }
            val chosen = if (voiceIntent.resolveActivity(pm) != null) voiceIntent else fallbackLaunch
            if (chosen != null) {
                runCatching { startActivity(chosen) }
                    .onFailure {
                        runCatching {
                            startActivity(Intent(Intent.ACTION_VOICE_COMMAND).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                        }
                    }
            } else {
                runCatching {
                    startActivity(Intent(Intent.ACTION_VOICE_COMMAND).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            }
        }, 250L)
    }

    private fun handleHeardSpeech(spoken: String) {
        val lower = spoken.lowercase(Locale.US).trim()
        Log.i("FridayWakeService", "STT heard (awake=$isAwake): $spoken")

        // Check Bixby handoff first so "Hey Bixby" releases our mic and opens Bixby immediately
        val bixbyMatch = bixbyRegex.find(lower)
        if (bixbyMatch != null) {
            val trailingGoal = spoken.substring(bixbyMatch.range.last + 1).trim(' ', ',', '.', '!')
            handOffToBixby(trailingGoal)
            return
        }

        // Always check sleep phrases first so "Bye Jarvis" / "Bye Friday" can never wake while sleeping
        if (sleepRegex.containsMatchIn(lower)) {
            if (isAwake) {
                val sleptPersona = activePersona
                stopLiveSession()
                isAwake = false
                pendingGoalAfterUnlock = null
                pendingApprovalDeferred?.takeIf { !it.isCompleted }?.complete(false)
                pendingApprovalDeferred = null
                activeExecutionJob?.cancel()
                activeExecutionJob = null
                JarvisAccessibilityService.emergencyStopped.set(true)
                isExecutingCommand = false
                sessionTurns.clear()
                lastCapturedOutput = ""
                stopActiveSpeech()
                wakeStatusText = "Sleeping (say \"Hey JARVIS\" or \"Hey FRIDAY\")"
                refreshNotification()
                Log.i("FridayWakeService", "Sleep command heard ($sleptPersona): $spoken")
                speak("Standing by.", persona = sleptPersona, allowWhileSleeping = true)
            }
            return
        }

        val wakeMatch = wakeRegex.find(lower)
        if (!isAwake) {
            // Standby: strictly ignore everything until explicit wake phrase ("Hey JARVIS" or "Hey FRIDAY")
            if (wakeMatch != null) {
                activePersona = personaFromMatch(wakeMatch)
                isAwake = true
                lastAwakeInteractionAt = System.currentTimeMillis()
                wakeStatusText = "$activePersona AWAKE (say \"Bye $activePersona\" to sleep)"
                refreshNotification()
                val trailingGoal = spoken.substring(wakeMatch.range.last + 1).trim(' ', ',', '.', '!')
                Log.i("FridayWakeService", "Wake heard ($activePersona): $spoken (goal='$trailingGoal')")
                if (trailingGoal.length >= 4) {
                    executeVoiceGoal(trailingGoal)
                } else {
                    speak("Yes, $activePersona listening.")
                    if (activePersona == "SUNDAY") tryStartLiveSession()
                }
            }
            return
        }

        // Already awake: allow seamless persona switch ("Hey JARVIS" / "Hey FRIDAY") or run command
        lastAwakeInteractionAt = System.currentTimeMillis()
        if (wakeMatch != null) {
            val nextPersona = personaFromMatch(wakeMatch)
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
        val fillerOnly = setOf("and", "so", "uh", "um", "well", "but", "like", "hmm", "hm", "ah", "er", "or", "the", "a", "an")
        if (clean.length >= 3 && clean.lowercase(Locale.US) !in fillerOnly) {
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

        activeExecutionJob?.cancel()
        JarvisAccessibilityService.emergencyStopped.set(false)
        isExecutingCommand = true
        wakeStatusText = "$activePersona Running: $goal"
        activeExecutionJob = scope.launch {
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

                // Direct phone utilities (flashlight/timer/alarm) & Mac Second Brain bridge (screen-off capable)
                val quickOutcome = QuickTools.tryHandle(applicationContext, goal, sessionContext)
                if (quickOutcome is QuickTools.Outcome.Handled) {
                    sessionTurns.add("User: $goal -> ${quickOutcome.reply}")
                    if (sessionTurns.size > 10) sessionTurns.removeAt(0)
                    speak(sanitizeSpeechSummary(quickOutcome.reply, quickOutcome.reply))
                    return@launch
                }

                // SUNDAY persona controls Mac (jarvis-hub) unless user explicitly asks for phone control
                val forcePhone = Regex("\\b(on\\s+my\\s+phone|this\\s+phone|on\\s+mobile)\\b", RegexOption.IGNORE_CASE)
                    .containsMatchIn(goal)
                if (activePersona.equals("SUNDAY", ignoreCase = true) && !forcePhone) {
                    val macReply = HubClient.askMacHub(applicationContext, goal)
                    sessionTurns.add("User (Mac): $goal -> $macReply")
                    if (sessionTurns.size > 10) sessionTurns.removeAt(0)
                    speak(sanitizeSpeechSummary(macReply, macReply))
                    return@launch
                }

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
                lastAwakeInteractionAt = System.currentTimeMillis()
                wakeStatusText = if (isAwake) {
                    "$activePersona AWAKE (say \"Bye $activePersona\" to sleep)"
                } else {
                    "Sleeping (say \"Hey SUNDAY\" or \"Hey FRIDAY\")"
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
        if (!usingAudioRecordVad) {
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
            }
            runCatching { recognizer?.startListening(intent) }
                .onFailure { if (!deferred.isCompleted) deferred.complete(false) }
        }
        val result = withTimeoutOrNull(12000L) { deferred.await() } ?: false
        pendingApprovalDeferred = null
        return result
    }
}
