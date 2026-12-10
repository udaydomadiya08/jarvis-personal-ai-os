package com.jarvis.mobileagent

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Base64
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit

/**
 * Real-time Gemini Live WebSocket client proxied through Mac jarvis-hub (/ws/live).
 * Streams 16 kHz PCM in, plays 24 kHz PCM out via AudioTrack, and triggers onFallback()
 * if Gemini Live hits free-tier limits or disconnects so Classic Groq/Kokoro takes over seamlessly.
 */
class LiveVoiceClient(
    private val wsUrl: String,
    private val onReady: () -> Unit,
    private val onSleepNow: () -> Unit,
    private val onSpeakingState: (Boolean) -> Unit,
    private val onFallback: (String) -> Unit
) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    @Volatile
    private var ws: WebSocket? = null
    @Volatile
    private var ready = false
    @Volatile
    private var closed = false
    private var track: AudioTrack? = null
    private var currentRate = 24000

    fun connect() {
        val req = Request.Builder().url(wsUrl).build()
        ws = client.newWebSocket(req, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                runCatching {
                    val obj = JSONObject(text)
                    when (obj.optString("type")) {
                        "ready" -> {
                            ready = true
                            onReady()
                        }
                        "audio" -> {
                            val b64 = obj.optString("pcmBase64", "")
                            val rate = obj.optInt("rate", 24000)
                            if (b64.isNotEmpty()) {
                                onSpeakingState(true)
                                playPcm(b64, rate)
                            }
                        }
                        "interrupted" -> {
                            stopPlayback()
                            onSpeakingState(false)
                        }
                        "turnComplete" -> {
                            onSpeakingState(false)
                        }
                        "sleepNow" -> {
                            close()
                            onSleepNow()
                        }
                        "fallback" -> {
                            val reason = obj.optString("reason", "limit")
                            close()
                            onFallback(reason)
                        }
                    }
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (!closed) {
                    Log.w("LiveVoiceClient", "Live socket failed: ${t.message}")
                    close()
                    onFallback(t.message ?: "network")
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (!closed) {
                    close()
                    onFallback(reason.ifBlank { "closed" })
                }
            }
        })
    }

    fun sendPcm(samples: ShortArray, count: Int) {
        val socket = ws ?: return
        if (!ready || closed || count <= 0) return
        val bb = ByteBuffer.allocate(count * 2).order(ByteOrder.LITTLE_ENDIAN)
        for (i in 0 until count) {
            bb.putShort(samples[i])
        }
        val b64 = Base64.encodeToString(bb.array(), Base64.NO_WRAP)
        val payload = JSONObject().apply {
            put("type", "pcm")
            put("data", b64)
        }.toString()
        socket.send(payload)
    }

    private fun ensureTrack(rate: Int): AudioTrack? {
        if (track != null && currentRate == rate) return track
        stopPlayback()
        currentRate = rate
        val minBuf = AudioTrack.getMinBufferSize(
            rate,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        ).coerceAtLeast(8192)
        return runCatching {
            AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setSampleRate(rate)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setBufferSizeInBytes(minBuf * 2)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build().also {
                    it.play()
                    track = it
                }
        }.getOrNull()
    }

    private fun playPcm(b64: String, rate: Int) {
        val bytes = Base64.decode(b64, Base64.DEFAULT)
        val t = ensureTrack(rate) ?: return
        runCatching { t.write(bytes, 0, bytes.size) }
    }

    private fun stopPlayback() {
        runCatching {
            track?.pause()
            track?.flush()
            track?.stop()
            track?.release()
        }
        track = null
    }

    fun close() {
        closed = true
        ready = false
        runCatching { ws?.close(1000, "bye") }
        ws = null
        stopPlayback()
        runCatching { client.dispatcher.executorService.shutdown() }
    }
}
