package com.jarvis.mobileagent

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import kotlin.coroutines.coroutineContext

/**
 * Shared HTTPS client for communicating with Mac jarvis-hub via Cloudflare Tunnel
 * with automatic tunnel URL refresh from hub_gist_url.
 */
object HubClient {

    private const val PREFS_NAME = "jarvis_agent_prefs"

    data class HubResponse(val code: Int, val bodyBytes: ByteArray) {
        val ok: Boolean get() = code in 200..299
        val text: String get() = bodyBytes.toString(Charsets.UTF_8)
    }

    suspend fun fetchKokoroWav(context: Context, text: String, voice: String): ByteArray? {
        val body = JSONObject().apply {
            put("text", text.take(500))
            put("voice", voice)
            put("speed", 1.0)
        }.toString()
        val resp = request(context, "POST", "/api/tts", body, timeoutMs = 5000) ?: return null
        return if (resp.ok && resp.bodyBytes.isNotEmpty()) resp.bodyBytes else null
    }

    suspend fun saveVaultNote(context: Context, title: String, content: String): String {
        val body = JSONObject().apply {
            put("title", title.take(80))
            put("content", content)
            put("folder", "10-Inbox")
            put("tags", org.json.JSONArray(listOf("mobile", "voice")))
        }.toString()
        val resp = request(context, "POST", "/api/vault/note", body)
            ?: return "Couldn't reach your Mac hub right now."
        if (!resp.ok) return "Mac hub returned an error saving the note."
        return "Saved to your Mac Obsidian Second Brain."
    }

    suspend fun searchVault(context: Context, query: String): String {
        val q = URLEncoder.encode(query.trim(), "UTF-8")
        val resp = request(context, "GET", "/api/vault/search?q=$q", null)
            ?: return "Couldn't reach your Mac Second Brain right now."
        if (!resp.ok) return "Could not search your notes right now."
        val results = runCatching { JSONObject(resp.text).optJSONArray("results") }.getOrNull()
        if (results == null || results.length() == 0) {
            return "No matching notes found in your Second Brain."
        }
        val top = results.optJSONObject(0)
        val file = top?.optString("file", "")?.substringAfterLast('/')?.removeSuffix(".md").orEmpty()
        val snippet = top?.optString("snippet", "")?.replace(Regex("\\s+"), " ")?.trim().orEmpty()
        return if (snippet.isNotEmpty()) {
            "From $file: ${snippet.take(180)}"
        } else {
            "Found note $file in your Second Brain."
        }
    }

    suspend fun getOpenTasksSummary(context: Context): String {
        val resp = request(context, "GET", "/api/tasks/intel?status=open", null)
            ?: return "Couldn't reach your Mac hub for deadlines right now."
        if (!resp.ok) return "Could not load your open deadlines."
        val tasks = runCatching { JSONObject(resp.text).optJSONArray("tasks") }.getOrNull()
        if (tasks == null || tasks.length() == 0) {
            return "You have no open tasks or deadlines tracked right now."
        }
        val count = tasks.length()
        val parts = mutableListOf<String>()
        for (i in 0 until minOf(3, count)) {
            val t = tasks.optJSONObject(i) ?: continue
            val title = t.optString("task", "").trim()
            val due = t.optString("dueLabel", "").ifBlank { t.optString("dueAt", "") }.trim()
            if (title.isNotEmpty()) {
                parts.add(if (due.isNotEmpty()) "$title ($due)" else title)
            }
        }
        return "You have $count open tasks. ${parts.joinToString("; ")}."
    }

    suspend fun getLiveWebSocketUrl(context: Context): String? = withContext(Dispatchers.IO) {
        val statusResp = request(context, "GET", "/api/live/status", null, timeoutMs = 4000) ?: return@withContext null
        if (!statusResp.ok) return@withContext null
        val ok = runCatching { JSONObject(statusResp.text).optBoolean("available", false) }.getOrDefault(false)
        if (!ok) return@withContext null

        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val hubUrl = prefs.getString("hub_url", "")?.trim()?.trimEnd('/').orEmpty()
        val hubToken = prefs.getString("hub_token", "")?.trim().orEmpty()
        if (!hubUrl.startsWith("https://") || hubToken.isEmpty()) return@withContext null
        val wsBase = "wss://" + hubUrl.removePrefix("https://")
        "$wsBase/ws/live?token=${URLEncoder.encode(hubToken, "UTF-8")}"
    }

    suspend fun askMacHub(context: Context, prompt: String): String {
        val body = JSONObject().apply {
            put("prompt", prompt)
            put("seeScreen", false)
        }.toString()
        val submitResp = request(context, "POST", "/api/chat?async=true", body, timeoutMs = 10000)
            ?: return "Couldn't reach your Mac hub right now."
        if (!submitResp.ok) return "Mac SUNDAY couldn't process that right now."

        val submitJson = runCatching { JSONObject(submitResp.text) }.getOrNull()
        val jobId = submitJson?.optString("jobId", "").orEmpty()
        if (jobId.isEmpty()) {
            return parseChatPayload(submitJson)
        }

        while (coroutineContext.isActive) {
            delay(1500L)
            val pollResp = request(context, "GET", "/api/chat/job/$jobId", null, timeoutMs = 10000) ?: continue
            if (!pollResp.ok) {
                if (pollResp.code == 404) return "Mac task expired before completing."
                continue
            }
            val pollJson = runCatching { JSONObject(pollResp.text) }.getOrNull() ?: continue
            when (pollJson.optString("status", "running")) {
                "done" -> return parseChatPayload(pollJson.optJSONObject("result"))
                "error" -> return pollJson.optString("error", "Mac SUNDAY hit an error.").ifBlank { "Mac SUNDAY hit an error." }
            }
        }
        return "Cancelled."
    }

    private fun parseChatPayload(obj: JSONObject?): String {
        if (obj == null) return "Sent to your Mac."
        val approval = obj.optJSONObject("approval")
        if (approval != null) {
            val id = approval.optString("id", "")
            val summary = approval.optString("summary", "that action")
            return "Queued on your Mac for approval number $id: $summary."
        }
        return obj.optJSONObject("message")?.optString("text", "")?.trim()
            ?.ifEmpty { "Sent to your Mac." } ?: "Sent to your Mac."
    }

    private suspend fun request(
        context: Context,
        method: String,
        path: String,
        jsonBody: String?,
        timeoutMs: Int = 8000
    ): HubResponse? = withContext(Dispatchers.IO) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val hubUrl = prefs.getString("hub_url", "")?.trim()?.trimEnd('/').orEmpty()
        val hubGistUrl = prefs.getString("hub_gist_url", "")?.trim().orEmpty()
        val hubToken = prefs.getString("hub_token", "")?.trim().orEmpty()
        if (hubToken.isEmpty()) return@withContext null

        if (hubUrl.startsWith("https://")) {
            val first = executeHttp("$hubUrl$path", method, hubToken, jsonBody, timeoutMs)
            if (first != null && first.ok) return@withContext first
        }
        if (hubGistUrl.startsWith("https://")) {
            val freshUrl = resolveTunnelFromGist(hubGistUrl)
            if (!freshUrl.isNullOrBlank() && freshUrl != hubUrl) {
                prefs.edit().putString("hub_url", freshUrl).apply()
                return@withContext executeHttp("$freshUrl$path", method, hubToken, jsonBody, timeoutMs)
            }
        }
        null
    }

    private fun executeHttp(
        fullUrl: String,
        method: String,
        token: String,
        jsonBody: String?,
        timeoutMs: Int
    ): HubResponse? = runCatching {
        val conn = (URL(fullUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = minOf(timeoutMs, 4000)
            readTimeout = timeoutMs
            setRequestProperty("Authorization", "Bearer $token")
            if (jsonBody != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
        }
        if (jsonBody != null) {
            conn.outputStream.use { it.write(jsonBody.toByteArray(Charsets.UTF_8)) }
        }
        val code = conn.responseCode
        val stream = if (code in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
        val bytes = stream.use { it.readBytes() }
        HubResponse(code, bytes)
    }.getOrNull()

    private fun resolveTunnelFromGist(gistUrl: String): String? = runCatching {
        val conn = (URL(gistUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 3000
            readTimeout = 4000
        }
        if (conn.responseCode !in 200..299) return@runCatching null
        val body = conn.inputStream.bufferedReader().use { it.readText() }.trim()
        if (body.startsWith("https://")) body.trimEnd('/') else null
    }.getOrNull()
}
