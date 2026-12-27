package dev.kaleve.monet.work

import android.app.job.JobInfo
import android.content.Context
import dev.kaleve.device.ApiError
import dev.kaleve.device.Unauthorized
import dev.kaleve.monet.OpenPage
import dev.kaleve.monet.core.ReplicaDisk
import dev.kaleve.monet.core.ReplicaLimit
import dev.kaleve.monet.core.ReviewLimit
import java.io.File
import dev.kaleve.monet.data.*
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.CancellationException

/** One round of private copies: send what was chosen on this phone, receive what was granted to it. */
class ReplicaTask(private val ctx: Context, private val job: Run) {
    /** True when it has to be tried again. */
    fun run(): Boolean = try { round() } finally { OpenPage.changed() }

    private fun round(): Boolean {
        val prefs = ReplicaPreferences(ctx)
        val revision = prefs.revision
        if (!prefs.enabled) return false
        val settings = Settings(ctx)
        val connection = settings.connection() ?: return false
        fun stopped() = job.stopped || !prefs.enabled || prefs.revision != revision || settings.generation != connection.generation
        if (stopped()) return false
        val client = ReplicaClient(connection.api,::stopped)
        prefs.report = "Sicherung läuft …"
        return try {
            val plans = client.request("plans")
            val selections = plans.getJSONArray("selections").strings()
            val disk = ReplicaDisk(prefs.root,prefs.budget.toLong() shl 30)
            val sources = prefs.sources
            var error: Exception? = null
            fun attempt(action: () -> Unit) {
                try { action() }
                catch (e: CancellationException) { throw e }
                catch (e: Unauthorized) { throw e }
                catch (e: Exception) { if (error == null) error = e }
            }
            if (!plans.getBoolean("publish") && sources.isNotEmpty()) error = ApiError(403)
            else for (source in sources) attempt {
                ReplicaTrees(ctx.contentResolver).publish(source,client,File(ctx.cacheDir,"replica-publish.part"))
            }
            for (selection in selections) attempt { client.receive(selection,prefs.root,disk) }
            client.check()
            error?.let { throw it }
            val time = DateFormat.getDateTimeInstance(DateFormat.SHORT,DateFormat.SHORT).format(Date())
            prefs.report = if (selections.isEmpty() && sources.isEmpty()) "Wähle unter Geräte aus, was dieses Telefon sichern soll."
                else "$time · ${sources.size} gesendet, ${selections.size} geprüft"
            false
        } catch (_: Unauthorized) {
            BackupState.rejected(settings,connection)
            false
        } catch (e: Exception) {
            if (stopped()) return false
            prefs.report = when (e) {
                is ReplicaLimit -> {
                    val missing = android.text.format.Formatter.formatFileSize(ctx,e.shortfall)
                    "Es fehlen $missing. Prüfe den freien Platz und die Speichergrenze. Frühere Sicherungen bleiben erhalten."
                }
                is ReviewLimit -> "Das Verzeichnis ist zu groß. Wähle kleinere Ordner."
                is SecurityException -> "Der Zugriff auf einen Ordner fehlt. Wähle ihn erneut."
                is ApiError -> when (e.status) {
                    403 -> "Prüfe die Freigabe auf der Geräteseite."
                    409 -> "Eine Quelle ist unvollständig. Prüfe deine Dateien."
                    507 -> "Auf dem Server ist zu wenig Platz."
                    else -> "Sicherung unvollständig. Serverfehler ${e.status}."
                }
                else -> "Sicherung unvollständig. Der letzte Stand bleibt erhalten."
            }
            !(e is ReplicaLimit || e is ReviewLimit || e is SecurityException || e is ApiError && e.status in 400..499)
        }
    }

    companion object {
        private fun job(ctx: Context, id: Int): JobInfo.Builder {
            val s = Settings(ctx)
            return Jobs.builder(ctx, id).setRequiresCharging(s.chargingOnly)
                .setRequiredNetworkType(if (s.wifiOnly) JobInfo.NETWORK_TYPE_UNMETERED else JobInfo.NETWORK_TYPE_ANY)
                .setRequiresStorageNotLow(true)
        }
        /** [keep] leaves existing jobs alone, see Scheduler.start. */
        fun schedule(ctx: Context, keep: Boolean = false) {
            if (!ReplicaPreferences(ctx).enabled) {
                if (!keep) {
                    Jobs.of(ctx).cancel(Jobs.REPLICA_PERIODIC)
                    Jobs.of(ctx).cancel(Jobs.REPLICA_NOW)
                    Run.cancel(Jobs.REPLICA_PERIODIC, Jobs.REPLICA_NOW)
                }
                return
            }
            Scheduler.every6Hours(ctx, job(ctx, Jobs.REPLICA_PERIODIC), keep)
        }
        /** A run that is waiting or under way starts over. */
        fun now(ctx: Context) {
            if (!ReplicaPreferences(ctx).enabled) return
            Run.cancel(Jobs.REPLICA_NOW)
            Jobs.of(ctx).schedule(job(ctx, Jobs.REPLICA_NOW).setPersisted(true).build())
        }
    }
}
