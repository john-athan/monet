package dev.kaleve.monet.work

import android.content.Context
import android.provider.MediaStore
import androidx.work.*
import dev.kaleve.monet.data.*
import dev.kaleve.device.TokenVault
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.TimeUnit

class BackupWorker(private val ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun getForegroundInfo(): ForegroundInfo = Notifications.info(ctx, 0, 0)

    /** One run at a time: the 6 hour job can wake the process, whose start asks for a run of its own. */
    override suspend fun doWork(): Result = oneAtATime.withLock { backup() }

    private suspend fun backup(): Result {
        if (!Media.hasAccess(ctx)) return Result.success()
        val settings = Settings(ctx)
        val connection = settings.connection() ?: return Result.success()
        val engine = Engine(ctx.contentResolver, settings, SqlHashStore(ctx,connection.generation), connection.api)
        fun stopped() = isStopped || settings.generation != connection.generation
        var lastNotify = 0L
        var posting: java.util.concurrent.Future<*>? = null
        try { setForeground(Notifications.info(ctx, 0, 0)) } catch (_: Exception) { /* not allowed from background: carry on without */ }
        val outcome = try {
            engine.run(progress = { d, t, part ->
                if (stopped()) return@run
                BackupState.running.value = BackupState.Progress(d, t)
                val now = System.currentTimeMillis()
                if (now - lastNotify > 1500) {
                    lastNotify = now
                    try { posting = setForegroundAsync(Notifications.info(ctx, d, t, part)) } catch (_: Exception) {}
                }
            }, stopped = ::stopped)
        } finally {
            BackupState.running.value = null
            // setForegroundAsync only queues the update. One that lands after WorkManager has already taken the
            // service down stays behind as an ongoing notification nobody removes, frozen at its count.
            try { posting?.get(5, TimeUnit.SECONDS) } catch (_: Exception) {}
            Notifications.clear(ctx)
        }
        return when (outcome) {
            Outcome.Done -> {
                settings.whileCurrent(connection.generation) { settings.lastBackupAt = System.currentTimeMillis() }
                Result.success()
            }
            Outcome.Retry -> if (stopped()) Result.success() else Result.retry()
            Outcome.Unauthorized -> {
                BackupState.rejected(settings,connection)
                Result.failure()
            }
        }
    }

    private companion object { val oneAtATime = Mutex() }
}

/** Fires when MediaStore changes (a system content observer), starts a backup and re-arms itself. */
class WatchWorker(private val ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        if (TokenVault(ctx).load() != null) { Scheduler.kick(ctx); Scheduler.watch(ctx, ExistingWorkPolicy.REPLACE) }
        return Result.success()
    }
}

object Scheduler {
    private fun constraints(s: Settings, allowMobile: Boolean = false): Constraints = Constraints.Builder()
        .setRequiredNetworkType(if (s.wifiOnly && !allowMobile) NetworkType.UNMETERED else NetworkType.CONNECTED)
        .setRequiresCharging(s.chargingOnly && !allowMobile)
        .build()

    /**
     * Every process start. Android often starts the process only to run one of these two jobs, so this may add a
     * missing job but never touch one that exists: replacing it cancels the very job the process was woken for.
     * After a swipe out of the recents WorkManager itself does just that (ForceStopRunnable reschedules everything)
     * and the photo that woke us is forgotten, so every start also looks for new photos.
     */
    fun start(ctx: Context) { schedule(ctx, ExistingPeriodicWorkPolicy.KEEP); kick(ctx) }

    /** After pairing and whenever a switch changes: the 6 hour job takes over the new conditions. */
    fun configure(ctx: Context) = schedule(ctx, ExistingPeriodicWorkPolicy.UPDATE)

    /** Safety net every 6 hours, plus the MediaStore watcher. The watcher depends on no switch. */
    private fun schedule(ctx: Context, periodic: ExistingPeriodicWorkPolicy) {
        ReplicaWorker.schedule(ctx, periodic)
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork("periodic", periodic,
            PeriodicWorkRequestBuilder<BackupWorker>(6, TimeUnit.HOURS).setConstraints(constraints(Settings(ctx))).build())
        watch(ctx, ExistingWorkPolicy.KEEP)
    }

    /** REPLACE is for the watcher itself, which re-arms while it still counts as running. */
    fun watch(ctx: Context, policy: ExistingWorkPolicy) {
        val b = OneTimeWorkRequestBuilder<WatchWorker>().setConstraints(
            Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED)
                .addContentUriTrigger(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true)
                .addContentUriTrigger(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true)
                .setTriggerContentUpdateDelay(10, TimeUnit.SECONDS)
                .setTriggerContentMaxDelay(60, TimeUnit.SECONDS)
                .build())
        WorkManager.getInstance(ctx).enqueueUniqueWork("watch", policy, b.build())
    }

    /** Expedited run now, under the switches. */
    fun kick(ctx: Context) {
        val s = Settings(ctx)
        val req = OneTimeWorkRequestBuilder<BackupWorker>()
            .setConstraints(constraints(s))
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("now", ExistingWorkPolicy.KEEP, req)
    }

    /** "Jetzt über mobile Daten senden": one run that ignores the WLAN and charging switches. */
    fun sendOverMobile(ctx: Context) {
        val s = Settings(ctx)
        val wm = WorkManager.getInstance(ctx)
        wm.cancelUniqueWork("now")
        val req = OneTimeWorkRequestBuilder<BackupWorker>()
            .setConstraints(constraints(s, allowMobile = true))
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .build()
        wm.enqueueUniqueWork("now-mobile", ExistingWorkPolicy.REPLACE, req)
    }

    fun cancelAll(ctx: Context) = WorkManager.getInstance(ctx).cancelAllWork()
}
