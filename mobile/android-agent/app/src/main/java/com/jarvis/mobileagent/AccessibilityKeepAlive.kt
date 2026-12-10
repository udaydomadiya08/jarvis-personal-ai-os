package com.jarvis.mobileagent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.IBinder
import android.provider.Settings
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

object AccessibilityKeepAlive {

    private const val CHANNEL_ID = "jarvis_keep_alive"
    private const val NOTIFICATION_ID = 1001

    private val SERVICE_COMPONENT: String
        get() = ComponentName(
            "com.jarvis.mobileagent",
            JarvisAccessibilityService::class.java.name
        ).flattenToString()

    fun hasWriteSecureSettings(context: Context): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            android.Manifest.permission.WRITE_SECURE_SETTINGS
        ) == PackageManager.PERMISSION_GRANTED
    }

    /**
     * Ensures JarvisAccessibilityService is listed in enabled_accessibility_services
     * and accessibility_enabled = 1. Requires WRITE_SECURE_SETTINGS (granted once via ADB).
     */
    fun ensureAccessibilityEnabled(context: Context): Boolean {
        val cr = context.contentResolver
        val target = SERVICE_COMPONENT
        val shortTarget = "com.jarvis.mobileagent/.JarvisAccessibilityService"

        val current = Settings.Secure.getString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: ""
        val services = current.split(':')
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .toMutableList()

        val alreadyListed = services.any {
            it.equals(target, ignoreCase = true) || it.equals(shortTarget, ignoreCase = true)
        }
        val masterEnabled = Settings.Secure.getInt(cr, Settings.Secure.ACCESSIBILITY_ENABLED, 0) == 1

        if (alreadyListed && masterEnabled) {
            return true
        }

        return runCatching {
            if (!alreadyListed) {
                services.add(target)
                Settings.Secure.putString(
                    cr,
                    Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
                    services.joinToString(":")
                )
            }
            if (!masterEnabled) {
                Settings.Secure.putInt(cr, Settings.Secure.ACCESSIBILITY_ENABLED, 1)
            }
            true
        }.getOrDefault(false)
    }

    fun startKeepAlive(context: Context) {
        val intent = Intent(context, KeepAliveService::class.java)
        runCatching {
            ContextCompat.startForegroundService(context, intent)
        }
    }

    fun buildNotification(context: Context): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                CHANNEL_ID,
                "JARVIS Keep-Alive",
                NotificationManager.IMPORTANCE_MIN
            ).apply {
                description = "Keeps JARVIS Accessibility active in the background"
                setShowBadge(false)
            }
            nm.createNotificationChannel(channel)
        }

        val openAppIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            context,
            0,
            openAppIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        return NotificationCompat.Builder(context, CHANNEL_ID)
            .setContentTitle("FRIDAY")
            .setContentText("Always-On Accessibility guard active")
            .setSmallIcon(android.R.drawable.ic_menu_compass)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(pendingIntent)
            .build()
    }
}

class KeepAliveService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var monitorJob: Job? = null

    override fun onCreate() {
        super.onCreate()
        startForeground(1001, AccessibilityKeepAlive.buildNotification(this))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        AccessibilityKeepAlive.ensureAccessibilityEnabled(applicationContext)
        if (monitorJob?.isActive != true) {
            monitorJob = scope.launch {
                while (isActive) {
                    if (JarvisAccessibilityService.instance == null) {
                        AccessibilityKeepAlive.ensureAccessibilityEnabled(applicationContext)
                    }
                    if (FridayWakeService.isEnabled(applicationContext) && !FridayWakeService.isRunning) {
                        FridayWakeService.startIfPermitted(applicationContext)
                    }
                    delay(15_000L)
                }
            }
        }
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        AccessibilityKeepAlive.ensureAccessibilityEnabled(applicationContext)
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        monitorJob?.cancel()
        scope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            AccessibilityKeepAlive.ensureAccessibilityEnabled(context)
            AccessibilityKeepAlive.startKeepAlive(context)
            AmbientAudioService.startIfPermitted(context)
            FridayWakeService.startIfPermitted(context)
        }
    }
}
