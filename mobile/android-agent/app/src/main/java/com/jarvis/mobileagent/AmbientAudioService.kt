package com.jarvis.mobileagent

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.util.UUID

class AmbientAudioService : Service() {

    companion object {
        const val CHANNEL_ID = "jarvis_ambient_mic"
        const val NOTIFICATION_ID = 1002
        const val PREFS_NAME = "jarvis_agent_prefs"
        const val DEFAULT_CLOUD_AUDIO_URL =
            "https://jarvis-cloud-bot.projec-extreme-ultiamte-autoomation.workers.dev/audio-memory"
        const val ACTION_STOP = "com.jarvis.mobileagent.AMBIENT_STOP"

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var lastStatusText: String = "Ambient Mic: Initializing..."
            private set

        fun isEnabled(context: Context): Boolean {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return prefs.getBoolean("ambient_enabled", true)
        }

        fun setEnabled(context: Context, enabled: Boolean) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean("ambient_enabled", enabled)
                .apply()
            if (enabled) {
                startIfPermitted(context)
            } else {
                context.stopService(Intent(context, AmbientAudioService::class.java))
            }
        }

        fun startIfPermitted(context: Context) {
            if (!isEnabled(context)) return
            val hasMic = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (!hasMic) {
                lastStatusText = "Ambient Mic: Waiting for RECORD_AUDIO permission"
                return
            }
            runCatching {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, AmbientAudioService::class.java)
                )
            }
        }
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var loopJob: Job? = null
    private var activeRecorder: MediaRecorder? = null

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
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP || !isEnabled(this)) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (loopJob?.isActive != true) {
            loopJob = scope.launch { runRecordingLoop() }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        stopRecorderSafely()
        loopJob?.cancel()
        scope.cancel()
        lastStatusText = "Ambient Mic: Stopped"
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun buildNotification(): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "JARVIS Ambient Audio Memory",
                NotificationManager.IMPORTANCE_MIN
            ).apply {
                description = "Background 3-minute audio chunk transcription to Obsidian Brain"
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            1,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("FRIDAY Ambient Memory")
            .setContentText("Recording 3m background chunks -> Obsidian RAG")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(pi)
            .build()
    }

    private suspend fun runRecordingLoop() {
        while (scope.isActive && isEnabled(applicationContext)) {
            if (FridayWakeService.isRunning) {
                stopRecorderSafely()
                lastStatusText = "Ambient Mic: Yielded to Voice Wake"
                delay(10_000L)
                continue
            }
            val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val intervalSec = prefs.getInt("ambient_interval_sec", 180).coerceIn(30, 600)
            val chunkFile = File(cacheDir, "ambient_${System.currentTimeMillis()}.m4a")

            val startedAt = Instant.now().toString()
            var peakAmplitude = 0
            val started = startRecorder(chunkFile)
            if (!started) {
                lastStatusText = "Ambient Mic: Waiting for mic availability..."
                delay(10_000L)
                continue
            }

            lastStatusText = "Ambient Mic: Recording ${intervalSec}s chunk -> Obsidian"
            val polls = (intervalSec * 2)
            for (i in 0 until polls) {
                if (!scope.isActive || !isEnabled(applicationContext)) break
                delay(500L)
                val amp = runCatching { activeRecorder?.maxAmplitude ?: 0 }.getOrDefault(0)
                if (amp > peakAmplitude) peakAmplitude = amp
            }
            stopRecorderSafely()

            if (chunkFile.exists() && chunkFile.length() > 1024 && peakAmplitude >= 250) {
                lastStatusText = "Ambient Mic: Transcribing via Groq Whisper..."
                val transcript = transcribeWithGroq(chunkFile)
                chunkFile.delete()
                if (!transcript.isNullOrBlank()) {
                    enqueueTranscript(
                        text = transcript,
                        recordedAt = startedAt,
                        durationSec = intervalSec
                    )
                    flushQueueToCloudAndHub()
                    lastStatusText = "Ambient Mic: Saved & synced (${transcript.take(40)}...)"
                } else {
                    lastStatusText = "Ambient Mic: No speech detected in chunk"
                }
            } else {
                chunkFile.delete()
                flushQueueToCloudAndHub()
                lastStatusText = "Ambient Mic: Silence skipped (peak=$peakAmplitude)"
            }
        }
    }

    private fun startRecorder(outFile: File): Boolean {
        return runCatching {
            val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(this)
            } else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.setAudioSamplingRate(16000)
            recorder.setAudioChannels(1)
            recorder.setAudioEncodingBitRate(32000)
            recorder.setOutputFile(outFile.absolutePath)
            recorder.prepare()
            recorder.start()
            activeRecorder = recorder
            true
        }.getOrElse {
            stopRecorderSafely()
            false
        }
    }

    private fun stopRecorderSafely() {
        val r = activeRecorder ?: return
        activeRecorder = null
        runCatching { r.stop() }
        runCatching { r.reset() }
        runCatching { r.release() }
    }

    private fun transcribeWithGroq(audioFile: File): String? {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val groqKey = prefs.getString("groq_key", "")?.trim().orEmpty()
        if (groqKey.isEmpty() || !audioFile.exists()) return null

        val boundary = "----JarvisBoundary${UUID.randomUUID().toString().replace("-", "")}"
        val url = URL("https://api.groq.com/openai/v1/audio/transcriptions")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = 15_000
            readTimeout = 45_000
            setRequestProperty("Authorization", "Bearer $groqKey")
            setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
        }

        return runCatching {
            BufferedOutputStream(conn.outputStream).use { out ->
                fun writePart(name: String, value: String) {
                    out.write("--$boundary\r\n".toByteArray())
                    out.write("Content-Disposition: form-data; name=\"$name\"\r\n\r\n".toByteArray())
                    out.write("$value\r\n".toByteArray())
                }
                writePart("model", "whisper-large-v3-turbo")
                writePart("response_format", "json")

                out.write("--$boundary\r\n".toByteArray())
                out.write(
                    "Content-Disposition: form-data; name=\"file\"; filename=\"${audioFile.name}\"\r\n".toByteArray()
                )
                out.write("Content-Type: audio/mp4\r\n\r\n".toByteArray())
                audioFile.inputStream().use { it.copyTo(out) }
                out.write("\r\n--$boundary--\r\n".toByteArray())
                out.flush()
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader()?.readText().orEmpty()
            if (code !in 200..299) return@runCatching null
            val text = JSONObject(body).optString("text", "").trim()
            if (isHallucinatedSilence(text)) null else text
        }.getOrNull().also {
            conn.disconnect()
        }
    }

    private fun isHallucinatedSilence(text: String): Boolean {
        val norm = text.lowercase().trim().trimEnd('.', '!', '?')
        return norm.isEmpty() ||
            norm == "thank you" ||
            norm == "thanks for watching" ||
            norm == "you" ||
            norm == "bye"
    }

    private fun queueFile(): File = File(filesDir, "pending_audio_memory.jsonl")

    private fun enqueueTranscript(text: String, recordedAt: String, durationSec: Int) {
        val obj = JSONObject().apply {
            put("text", text)
            put("recordedAt", recordedAt)
            put("durationSec", durationSec)
            put("device", Build.MODEL ?: "samsung-m35")
            put("source", "phone-ambient-mic")
        }
        queueFile().appendText(obj.toString() + "\n")
    }

    private fun flushQueueToCloudAndHub() {
        val qFile = queueFile()
        if (!qFile.exists()) return
        val lines = qFile.readLines().map { it.trim() }.filter { it.isNotEmpty() }
        if (lines.isEmpty()) return

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val cloudUrl = prefs.getString("cloud_audio_url", DEFAULT_CLOUD_AUDIO_URL)?.trim()
            .orEmpty().ifEmpty { DEFAULT_CLOUD_AUDIO_URL }
        val cloudSecret = prefs.getString("cloud_secret", "")?.trim().orEmpty()

        val remaining = mutableListOf<String>()
        for (line in lines) {
            val sent = postJson(cloudUrl, line, cloudSecret)
            if (!sent) remaining.add(line)
        }
        if (remaining.isEmpty()) {
            qFile.delete()
        } else {
            qFile.writeText(remaining.takeLast(200).joinToString("\n") + "\n")
        }
    }

    private fun postJson(endpoint: String, jsonBody: String, secret: String): Boolean {
        return runCatching {
            val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = 10_000
                readTimeout = 15_000
                setRequestProperty("Content-Type", "application/json")
                if (secret.isNotEmpty()) {
                    setRequestProperty("x-nirma-secret", secret)
                }
            }
            conn.outputStream.use { it.write(jsonBody.toByteArray(Charsets.UTF_8)) }
            val ok = conn.responseCode in 200..299
            conn.disconnect()
            ok
        }.getOrDefault(false)
    }
}
