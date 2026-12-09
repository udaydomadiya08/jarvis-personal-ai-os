package com.jarvis.mobileagent

import android.content.Context
import android.content.Intent
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.provider.AlarmClock
import java.util.Locale

/**
 * Handles fast, screen-off-capable phone utilities (flashlight, timers, alarms)
 * and Mac Second Brain / delegation commands without UI automation.
 */
object QuickTools {

    sealed class Outcome {
        data class Handled(val reply: String) : Outcome()
        object NotHandled : Outcome()
    }

    private val torchRegex = Regex(
        "\\b(?:turn|switch|put)?\\s*(on|off)?\\s*(?:the\\s+)?(flashlight|torch|flash\\s*light)\\s*(on|off)?\\b",
        RegexOption.IGNORE_CASE
    )
    private val timerRegex = Regex(
        "\\b(?:set|start)\\s+(?:a\\s+)?timer\\s+(?:for\\s+)?(\\d+)\\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\\b",
        RegexOption.IGNORE_CASE
    )
    private val alarmRegex = Regex(
        "\\b(?:set|wake\\s+me)\\s+(?:an\\s+)?alarm\\s+(?:for|at)\\s+(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)?\\b",
        RegexOption.IGNORE_CASE
    )
    private val saveNoteRegex = Regex(
        "^(?:save\\s+(?:a\\s+)?note|note\\s+to\\s+self|save\\s+to\\s+second\\s+brain|remember\\s+that)[:\\s,]+(.+)$",
        RegexOption.IGNORE_CASE
    )
    private val searchNotesRegex = Regex(
        "\\b(?:search\\s+(?:my\\s+)?notes\\s+(?:for|about)|what\\s+do\\s+my\\s+notes\\s+say\\s+about)\\s+(.+)$",
        RegexOption.IGNORE_CASE
    )
    private val deadlinesRegex = Regex(
        "\\b(?:check\\s+(?:my\\s+)?(?:deadlines|tasks|assignments)|pending\\s+(?:tasks|deadlines)|any\\s+assignments\\s+due|what(?:'s|\\s+is)\\s+(?:my\\s+)?next\\s+deadline)\\b",
        RegexOption.IGNORE_CASE
    )
    private val macDelegateRegex = Regex(
        "^(?:(?:on|ask|tell)\\s+my\\s+(?:mac|laptop|macbook|computer)[,:\\s]+(.+)|lock\\s+my\\s+(?:mac|laptop))$",
        RegexOption.IGNORE_CASE
    )

    suspend fun tryHandle(context: Context, goal: String, sessionContext: String): Outcome {
        val trimmed = goal.trim()

        torchRegex.find(trimmed)?.let { m ->
            val dir = (m.groupValues[1].ifBlank { m.groupValues[3] }).lowercase(Locale.US)
            val turnOn = dir != "off"
            return Outcome.Handled(setFlashlight(context, turnOn))
        }

        timerRegex.find(trimmed)?.let { m ->
            val value = m.groupValues[1].toIntOrNull() ?: return@let
            val unit = m.groupValues[2].lowercase(Locale.US)
            val seconds = when {
                unit.startsWith("h") -> value * 3600
                unit.startsWith("m") -> value * 60
                else -> value
            }.coerceIn(1, 86400)
            return Outcome.Handled(startTimer(context, seconds, "${value} ${m.groupValues[2]}"))
        }

        alarmRegex.find(trimmed)?.let { m ->
            var hour = m.groupValues[1].toIntOrNull() ?: return@let
            val minute = m.groupValues[2].toIntOrNull() ?: 0
            val ampm = m.groupValues[3].lowercase(Locale.US).replace(".", "")
            if (ampm == "pm" && hour in 1..11) hour += 12
            if (ampm == "am" && hour == 12) hour = 0
            if (hour in 0..23 && minute in 0..59) {
                return Outcome.Handled(setAlarm(context, hour, minute))
            }
        }

        saveNoteRegex.find(trimmed)?.let { m ->
            val body = m.groupValues[1].trim()
            if (body.isNotEmpty()) {
                val title = "Mobile Note ${java.time.LocalDate.now()}"
                return Outcome.Handled(HubClient.saveVaultNote(context, title, body))
            }
        }

        searchNotesRegex.find(trimmed)?.let { m ->
            val q = m.groupValues[1].trim()
            if (q.isNotEmpty()) {
                return Outcome.Handled(HubClient.searchVault(context, q))
            }
        }

        if (deadlinesRegex.containsMatchIn(trimmed)) {
            return Outcome.Handled(HubClient.getOpenTasksSummary(context))
        }

        macDelegateRegex.find(trimmed)?.let { m ->
            val subPrompt = m.groupValues[1].trim().ifEmpty { trimmed }
            return Outcome.Handled(HubClient.askMacHub(context, subPrompt))
        }

        // Also support "save this to second brain" using last captured session context
        if (Regex("\\b(save\\s+(?:this|that|it)\\s+to\\s+(?:obsidian|second\\s+brain|notes))\\b", RegexOption.IGNORE_CASE)
                .containsMatchIn(trimmed) && sessionContext.isNotBlank()
        ) {
            val title = "Captured Note ${java.time.LocalDate.now()}"
            return Outcome.Handled(HubClient.saveVaultNote(context, title, sessionContext))
        }

        return Outcome.NotHandled
    }

    private fun setFlashlight(context: Context, enable: Boolean): String {
        return runCatching {
            val cm = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
            val cameraId = cm.cameraIdList.firstOrNull { id ->
                val chars = cm.getCameraCharacteristics(id)
                val hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
                val isBack = chars.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK
                hasFlash && isBack
            } ?: cm.cameraIdList.firstOrNull { id ->
                cm.getCameraCharacteristics(id).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
            } ?: return "No flashlight available on this device."
            cm.setTorchMode(cameraId, enable)
            if (enable) "Flashlight turned on." else "Flashlight turned off."
        }.getOrElse {
            "Could not toggle the flashlight."
        }
    }

    private fun startTimer(context: Context, seconds: Int, label: String): String {
        return runCatching {
            val intent = Intent(AlarmClock.ACTION_SET_TIMER).apply {
                putExtra(AlarmClock.EXTRA_LENGTH, seconds)
                putExtra(AlarmClock.EXTRA_MESSAGE, "JARVIS Timer")
                putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            "Timer set for $label."
        }.getOrElse {
            "Could not start timer."
        }
    }

    private fun setAlarm(context: Context, hour: Int, minute: Int): String {
        return runCatching {
            val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
                putExtra(AlarmClock.EXTRA_HOUR, hour)
                putExtra(AlarmClock.EXTRA_MINUTES, minute)
                putExtra(AlarmClock.EXTRA_MESSAGE, "JARVIS Alarm")
                putExtra(AlarmClock.EXTRA_SKIP_UI, true)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            val paddedMin = minute.toString().padStart(2, '0')
            "Alarm set for $hour:$paddedMin."
        }.getOrElse {
            "Could not set alarm."
        }
    }
}
