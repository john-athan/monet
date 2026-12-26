package dev.kaleve.monet.work

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Log
import dev.kaleve.device.TokenVault
import dev.kaleve.monet.data.Settings
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

/** One job per purpose: the id is what makes each unique. */
object Jobs {
    /** Every 6 hours, the safety net for new photos. */
    const val PERIODIC = 1
    /** Waits for MediaStore to change. */
    const val WATCH = 2
    /** A run asked for now, under the switches. */
    const val NOW = 3
    /** "Jetzt über mobile Daten senden". */
    const val NOW_MOBILE = 4
    const val REPLICA_PERIODIC = 5
    const val REPLICA_NOW = 6

    val names = mapOf(PERIODIC to "backup-periodic", WATCH to "watch", NOW to "backup-now", NOW_MOBILE to "backup-mobile",
        REPLICA_PERIODIC to "replica-periodic", REPLICA_NOW to "replica-now")

    fun of(context: Context): JobScheduler = context.getSystemService(JobScheduler::class.java)

    fun builder(context: Context, id: Int): JobInfo.Builder =
        JobInfo.Builder(id, ComponentName(context, MonetJobs::class.java)).setTraceTag(names.getValue(id))
}

/**
 * One run of a job's work. [stopped] is what the work asks between its steps. While the foreground service holds the
 * run, the job ending does not stop it: a long upload goes on; only cancelling it does.
 */
class Run(val id: Int) {
    @Volatile var stopped = false
        private set
    @Volatile var held = false

    fun jobEnded() { if (!held) stopped = true }
    fun cancel() { stopped = true }

    companion object {
        private val live = ConcurrentHashMap.newKeySet<Run>()
        /** One thread for each kind of work, so two backups or two copies never overlap. */
        private val backups = Executors.newSingleThreadExecutor()
        private val replicas = Executors.newSingleThreadExecutor()

        /** [work] returns true when it has to be tried again. */
        fun start(context: Context, id: Int, done: (Run, Boolean) -> kotlin.Unit): Run {
            val run = Run(id)
            live += run
            val replica = id == Jobs.REPLICA_PERIODIC || id == Jobs.REPLICA_NOW
            (if (replica) replicas else backups).execute {
                var again = false
                try {
                    if (!run.stopped) again = if (replica) ReplicaTask(context, run).run() else BackupTask(context, run).run()
                } catch (e: Exception) {
                    Log.e("Monet", "job ${Jobs.names[id]} failed", e)
                } finally {
                    // tools/test-wake.sh waits for this line
                    Log.i("Monet", "job ${Jobs.names[id]} finished, stopped=${run.stopped} again=$again")
                    live -= run
                    done(run, again)
                }
            }
            return run
        }

        fun cancel(vararg ids: Int) = live.forEach { if (it.id in ids) it.cancel() }
    }
}

/** Every job of the app. The system holds a wake lock until [jobFinished] or [onStopJob]. */
class MonetJobs : JobService() {
    private val main = Handler(Looper.getMainLooper())
    private val running = HashMap<Int, Run>()

    override fun onStartJob(params: JobParameters): Boolean {
        val id = params.jobId
        if (id == Jobs.WATCH) {
            // fired by a change of MediaStore: ask for a backup and wait for the next change
            if (TokenVault(this).load() != null) { Scheduler.kick(this); Scheduler.watch(this, replace = true) }
            return false
        }
        running[id] = Run.start(applicationContext, id) { run, again ->
            main.post { if (running[id] === run) { running.remove(id); jobFinished(params, again) } }
        }
        return true
    }

    /** Conditions gone, time used up or the job replaced: have it run again later. */
    override fun onStopJob(params: JobParameters): Boolean {
        running.remove(params.jobId)?.jobEnded()
        return true
    }
}

/** After a reboot or an update the content trigger is gone and nothing else may start the process for hours. */
class Restart : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // MonetApp.onCreate has already scheduled; this receiver only has to exist for that to happen
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            if (TokenVault(context).load() != null) Scheduler.start(context.applicationContext)
        }
    }
}

object Scheduler {
    private const val HOURS_6 = 6 * 60 * 60 * 1000L

    /**
     * Every process start. Android often starts the process only to run one of these jobs, so this may add a
     * missing job but never touch one that exists: scheduling it again cancels the very job the process was woken for.
     * A force stop removes every job and the photo that would have woken us is forgotten, so every start also looks
     * for new photos.
     */
    fun start(context: Context) {
        ReplicaTask.schedule(context, keep = true)
        periodic(context, keep = true)
        watch(context, replace = false)
        kick(context)
    }

    /** After pairing and whenever a switch changes: the 6 hour job takes over the new conditions. */
    fun configure(context: Context) {
        ReplicaTask.schedule(context)
        periodic(context, keep = false)
        watch(context, replace = false)
    }

    private fun periodic(context: Context, keep: Boolean) {
        val s = Settings(context)
        every6Hours(context, Jobs.builder(context, Jobs.PERIODIC)
            .setRequiredNetworkType(if (s.wifiOnly) JobInfo.NETWORK_TYPE_UNMETERED else JobInfo.NETWORK_TYPE_ANY)
            .setRequiresCharging(s.chargingOnly), keep)
    }

    /** A job that exists with these conditions is left alone, so a change of nothing never stops a run. */
    @Suppress("DEPRECATION")  // networkType reads back exactly what the builder was given
    fun every6Hours(context: Context, builder: JobInfo.Builder, keep: Boolean) {
        val job = builder.setPeriodic(HOURS_6).setPersisted(true).build()
        val jobs = Jobs.of(context)
        val old = jobs.getPendingJob(job.id)
        if (old != null && (keep || old.networkType == job.networkType && old.isRequireCharging == job.isRequireCharging)) return
        jobs.schedule(job)
    }

    /**
     * Fires when MediaStore changes, after 10 quiet seconds and at most 60. It depends on no switch and cannot survive
     * a reboot, see [Restart]. [replace] is for the job itself, which re-arms while it still counts as pending.
     */
    fun watch(context: Context, replace: Boolean) {
        val jobs = Jobs.of(context)
        if (!replace && jobs.getPendingJob(Jobs.WATCH) != null) return
        val images: Uri = MediaStore.Images.Media.EXTERNAL_CONTENT_URI
        val videos: Uri = MediaStore.Video.Media.EXTERNAL_CONTENT_URI
        jobs.schedule(Jobs.builder(context, Jobs.WATCH)
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .addTriggerContentUri(JobInfo.TriggerContentUri(images, JobInfo.TriggerContentUri.FLAG_NOTIFY_FOR_DESCENDANTS))
            .addTriggerContentUri(JobInfo.TriggerContentUri(videos, JobInfo.TriggerContentUri.FLAG_NOTIFY_FOR_DESCENDANTS))
            .setTriggerContentUpdateDelay(10_000)
            .setTriggerContentMaxDelay(60_000)
            .build())
    }

    /** Expedited run now, under the switches; one that is waiting or running is enough. */
    fun kick(context: Context) {
        if (Jobs.of(context).getPendingJob(Jobs.NOW) != null) return
        val s = Settings(context)
        now(context, Jobs.NOW, if (s.wifiOnly) JobInfo.NETWORK_TYPE_UNMETERED else JobInfo.NETWORK_TYPE_ANY, s.chargingOnly)
    }

    /** "Jetzt über mobile Daten senden": one run that ignores the WLAN and charging switches. */
    fun sendOverMobile(context: Context) {
        Jobs.of(context).cancel(Jobs.NOW)
        Run.cancel(Jobs.NOW)
        now(context, Jobs.NOW_MOBILE, JobInfo.NETWORK_TYPE_ANY, charging = false)
    }

    /** Expedited where Android allows it: not for a job that waits for power, and not beyond the day's quota. */
    private fun now(context: Context, id: Int, network: Int, charging: Boolean) {
        val jobs = Jobs.of(context)
        fun job() = Jobs.builder(context, id).setRequiredNetworkType(network).setRequiresCharging(charging).setPersisted(true)
        if (!charging && jobs.schedule(job().setExpedited(true).build()) == JobScheduler.RESULT_SUCCESS) return
        jobs.schedule(job().build())
    }

    fun cancelAll(context: Context) {
        Jobs.of(context).cancelAll()
        Run.cancel(*Jobs.names.keys.toIntArray())
    }

    /**
     * Versions up to 0.8 ran on WorkManager, which keeps its jobs in a namespace of its own and a database beside
     * them. Both point to classes that are gone.
     */
    fun dropWorkManager(context: Context) {
        val database = java.io.File(context.noBackupFilesDir, "androidx.work.workdb")
        if (!database.exists()) return
        Jobs.of(context).forNamespace("androidx.work.systemjobscheduler").cancelAll()
        context.deleteSharedPreferences("androidx.work.util.preferences")
        for (suffix in listOf("-shm", "-wal", "")) java.io.File(database.path + suffix).delete()
    }

}
