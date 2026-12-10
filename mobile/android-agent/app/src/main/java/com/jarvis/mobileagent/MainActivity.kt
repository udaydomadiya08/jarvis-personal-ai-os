package com.jarvis.mobileagent

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.speech.RecognizerIntent
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.coroutines.resume

class MainActivity : AppCompatActivity() {

    private lateinit var tvStatus: TextView
    private lateinit var tvAmbientStatus: TextView
    private lateinit var btnAmbientToggle: Button
    private lateinit var btnWakeToggle: Button
    private lateinit var etGoal: EditText
    private lateinit var tvLog: TextView
    private lateinit var scrollLog: ScrollView
    private var activeJob: Job? = null

    private val voiceLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val matches = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
            val spoken = matches?.firstOrNull()?.trim()
            if (!spoken.isNullOrEmpty()) {
                etGoal.setText(spoken)
                appendLog("Voice heard: \"$spoken\"")
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        tvStatus = findViewById(R.id.tvStatus)
        tvAmbientStatus = findViewById(R.id.tvAmbientStatus)
        btnAmbientToggle = findViewById(R.id.btnAmbientToggle)
        btnWakeToggle = findViewById(R.id.btnWakeToggle)
        etGoal = findViewById(R.id.etGoal)
        tvLog = findViewById(R.id.tvLog)
        scrollLog = findViewById(R.id.scrollLog)

        findViewById<Button>(R.id.btnEnableAccessibility).setOnClickListener {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }

        findViewById<Button>(R.id.btnVoice).setOnClickListener {
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PROMPT, "Tell FRIDAY what to do on your phone")
            }
            runCatching { voiceLauncher.launch(intent) }
                .onFailure { appendLog("Voice recognizer unavailable on device.") }
        }

        findViewById<Button>(R.id.btnRun).setOnClickListener {
            val goal = etGoal.text.toString().trim()
            if (goal.isEmpty()) {
                appendLog("Enter a task goal first.")
                return@setOnClickListener
            }
            startAgentTask(goal)
        }

        findViewById<Button>(R.id.btnStop).setOnClickListener {
            JarvisAccessibilityService.emergencyStopped.set(true)
            activeJob?.cancel()
            appendLog("EMERGENCY STOP triggered.")
        }

        findViewById<Button>(R.id.btnSettings).setOnClickListener {
            showSettingsDialog()
        }

        btnAmbientToggle.setOnClickListener {
            val next = !AmbientAudioService.isEnabled(this)
            AmbientAudioService.setEnabled(this, next)
            refreshStatus()
        }

        btnWakeToggle.setOnClickListener {
            val next = !FridayWakeService.isEnabled(this)
            FridayWakeService.setEnabled(this, next)
            refreshStatus()
        }

        AccessibilityKeepAlive.ensureAccessibilityEnabled(this)
        AccessibilityKeepAlive.startKeepAlive(this)
        AmbientAudioService.startIfPermitted(this)
        FridayWakeService.startIfPermitted(this)
        ensureUnrestrictedBatteryOnce()
    }

    private fun ensureUnrestrictedBatteryOnce() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (pm.isIgnoringBatteryOptimizations(packageName)) return
        val prefs = getSharedPreferences("jarvis_agent_prefs", Context.MODE_PRIVATE)
        if (prefs.getBoolean("asked_battery_opt", false)) return
        prefs.edit().putBoolean("asked_battery_opt", true).apply()
        runCatching {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        }
    }

    override fun onResume() {
        super.onResume()
        AccessibilityKeepAlive.ensureAccessibilityEnabled(this)
        AmbientAudioService.startIfPermitted(this)
        FridayWakeService.startIfPermitted(this)
        refreshStatus()
    }

    private fun refreshStatus() {
        val enabled = JarvisAccessibilityService.instance != null
        val selfHeal = AccessibilityKeepAlive.hasWriteSecureSettings(this)
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        val batteryFree = Build.VERSION.SDK_INT < Build.VERSION_CODES.M ||
            pm.isIgnoringBatteryOptimizations(packageName)
        tvStatus.text = if (enabled) {
            if (selfHeal) {
                "Accessibility: ACTIVE · Battery: ${if (batteryFree) "UNRESTRICTED" else "OPTIMIZED"}"
            } else {
                "Accessibility: ACTIVE (Grant WRITE_SECURE_SETTINGS via ADB for Always-On Self-Heal)"
            }
        } else {
            "Accessibility: OFF — Tap 'Enable Accessibility' -> Installed apps -> JARVIS Mobile Agent"
        }
        val ambientOn = AmbientAudioService.isEnabled(this)
        btnAmbientToggle.text = if (ambientOn) "Ambient: ON" else "Ambient: OFF"
        val wakeOn = FridayWakeService.isEnabled(this)
        btnWakeToggle.text = if (wakeOn) "Voice: ON" else "Voice: OFF"
        tvAmbientStatus.text = if (ambientOn) {
            AmbientAudioService.lastStatusText
        } else {
            "Ambient Mic: OFF (Manual Mic button still works)"
        }
    }

    private fun startAgentTask(goal: String) {
        if (JarvisAccessibilityService.instance == null) {
            appendLog("Enable Accessibility Service first before running tasks.")
            return
        }
        activeJob?.cancel()
        val config = loadConfig()
        val runner = AgentRunner(
            onLog = { msg -> runOnUiThread { appendLog(msg) } },
            onRequestApproval = { reason -> askUserApproval(reason) }
        )
        activeJob = lifecycleScope.launch {
            runner.runTask(goal, config)
        }
    }

    private suspend fun askUserApproval(reason: String): Boolean =
        suspendCancellableCoroutine { cont ->
            runOnUiThread {
                AlertDialog.Builder(this)
                    .setTitle("JARVIS Approval Required")
                    .setMessage("$reason\n\nAllow JARVIS to perform this action?")
                    .setCancelable(false)
                    .setPositiveButton("Approve") { _, _ ->
                        if (cont.isActive) cont.resume(true)
                    }
                    .setNegativeButton("Deny") { _, _ ->
                        if (cont.isActive) cont.resume(false)
                    }
                    .show()
            }
        }

    private fun showSettingsDialog() {
        val prefs = getSharedPreferences("jarvis_agent_prefs", Context.MODE_PRIVATE)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 24, 48, 12)
        }

        val etGemini = EditText(this).apply {
            hint = "Gemini API Key (Free tier - aistudio.google.com)"
            setText(prefs.getString("gemini_key", ""))
        }
        val etGroq = EditText(this).apply {
            hint = "Groq API Key (Optional free fallback)"
            setText(prefs.getString("groq_key", ""))
        }
        val etOpenRouter = EditText(this).apply {
            hint = "OpenRouter API Key (Optional :free fallback)"
            setText(prefs.getString("openrouter_key", ""))
        }
        val etLocal = EditText(this).apply {
            hint = "Local Termux/Ollama Endpoint"
            setText(prefs.getString("local_endpoint", "http://127.0.0.1:8789/plan"))
        }

        listOf(etGemini, etGroq, etOpenRouter, etLocal).forEach { layout.addView(it) }

        AlertDialog.Builder(this)
            .setTitle("AI Backend Settings (Stored Locally)")
            .setView(layout)
            .setPositiveButton("Save") { _, _ ->
                prefs.edit()
                    .putString("gemini_key", etGemini.text.toString().trim())
                    .putString("groq_key", etGroq.text.toString().trim())
                    .putString("openrouter_key", etOpenRouter.text.toString().trim())
                    .putString("local_endpoint", etLocal.text.toString().trim())
                    .apply()
                appendLog("Saved AI settings locally on device.")
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun loadConfig(): ProviderConfig {
        val prefs = getSharedPreferences("jarvis_agent_prefs", Context.MODE_PRIVATE)
        return ProviderConfig(
            geminiKey = prefs.getString("gemini_key", "") ?: "",
            groqKey = prefs.getString("groq_key", "") ?: "",
            openRouterKey = prefs.getString("openrouter_key", "") ?: "",
            localEndpoint = prefs.getString("local_endpoint", "http://127.0.0.1:8789/plan")
                ?: "http://127.0.0.1:8789/plan"
        )
    }

    private fun appendLog(line: String) {
        val ts = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
        val current = tvLog.text.toString()
        val updated = if (current.isBlank()) "[$ts] $line" else "$current\n[$ts] $line"
        tvLog.text = updated
        scrollLog.post { scrollLog.fullScroll(ScrollView.FOCUS_DOWN) }
    }
}
