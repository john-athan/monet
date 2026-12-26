package dev.kaleve.monet.work

import android.content.Context
import dev.kaleve.monet.data.*

/** One backup run of [Engine], with the progress the status screen and the notification show. */
class BackupTask(private val ctx: Context, private val job: Run) {
    /** True when it has to be tried again. */
    fun run(): Boolean {
        if (!Media.hasAccess(ctx)) return false
        val settings = Settings(ctx)
        val connection = settings.connection() ?: return false
        val engine = Engine(ctx.contentResolver, settings, SqlHashStore(ctx,connection.generation), connection.api)
        fun stopped() = job.stopped || settings.generation != connection.generation
        var lastNotify = 0L
        val foreground = BackupService.hold(ctx, job)
        val outcome = try {
            engine.run(progress = { d, t, part ->
                if (stopped()) return@run
                BackupState.running.value = BackupState.Progress(d, t)
                val now = System.currentTimeMillis()
                if (foreground && now - lastNotify > 1500) {
                    lastNotify = now
                    Notifications.show(ctx, d, t, part)
                }
            }, stopped = ::stopped)
        } finally {
            BackupState.running.value = null
            if (foreground) BackupService.release(ctx, job)
        }
        return when (outcome) {
            Outcome.Done -> {
                settings.whileCurrent(connection.generation) { settings.lastBackupAt = System.currentTimeMillis() }
                false
            }
            Outcome.Retry -> !stopped()
            Outcome.Unauthorized -> {
                BackupState.rejected(settings,connection)
                false
            }
        }
    }
}
