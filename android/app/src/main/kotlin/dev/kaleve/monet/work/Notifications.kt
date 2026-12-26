package dev.kaleve.monet.work

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import dev.kaleve.monet.MainActivity
import dev.kaleve.monet.R

object Notifications {
    private const val CHANNEL = "backup"
    const val ID = 4321

    fun clear(context: Context) = context.getSystemService(NotificationManager::class.java).cancel(ID)

    fun show(context: Context, done: Int, total: Int, part: Float) =
        context.getSystemService(NotificationManager::class.java).notify(ID, build(context, done, total, part))

    /** [part] is how far the file being sent is, so the bar moves during a long video too. */
    fun build(context: Context, done: Int, total: Int, part: Float = 0f): Notification {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, context.getString(R.string.channel_name), NotificationManager.IMPORTANCE_LOW))
        return Notification.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(context.getString(R.string.notif_title))
            .setContentText(if (total > 0) context.getString(R.string.sichert_von, done, total) else null)
            .setProgress(total * 100, done * 100 + (part.coerceIn(0f, 1f) * 100).toInt(), total == 0)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
            .build()
    }
}

/**
 * Keeps the process in the foreground, with the progress notification, while a backup runs, so that a long upload is
 * not ended after the ten minutes a job gets. Android only allows the start while the app may act in the foreground;
 * otherwise the backup runs as a plain job and goes on in the next one.
 */
class BackupService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        instance = this
        try {
            startForeground(Notifications.ID, Notifications.build(this, 0, 0), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } catch (_: IllegalStateException) {
            // Refused only here, after startForegroundService went through: a process woken by BOOT_COMPLETED may not
            // start a dataSync service (Android 15+). Uncaught, this ends the app and Android stops running its jobs.
            holding?.held = false
            holding = null
        }
        if (holding == null) end()
        return START_NOT_STICKY
    }

    /** The day's foreground time for data sync is used up (Android 15+). */
    override fun onTimeout(startId: Int, fgsType: Int) {
        holding?.let { it.held = false; it.cancel() }
        holding = null
        end()
    }

    private fun end() {
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
        instance = null
    }

    override fun onDestroy() { instance = null }

    companion object {
        private val main = Handler(Looper.getMainLooper())
        private var instance: BackupService? = null
        @Volatile private var holding: Run? = null

        /** True when the service will carry [run]. */
        fun hold(context: Context, run: Run): Boolean = try {
            holding = run
            run.held = true
            context.startForegroundService(Intent(context, BackupService::class.java))
            true
        } catch (_: Exception) {  // not allowed from the background: carry on without
            run.held = false
            holding = null
            false
        }

        /** The service is ended on the main thread, so never before it has called startForeground. */
        fun release(context: Context, run: Run) {
            main.post {
                if (holding === run) {
                    holding = null
                    instance?.end()
                }
                Notifications.clear(context)
            }
        }
    }
}
