package dev.kaleve.monet.work

import android.content.Context
import androidx.work.*
import dev.kaleve.device.ApiError
import dev.kaleve.device.Unauthorized
import dev.kaleve.monet.core.ReplicaDisk
import dev.kaleve.monet.core.ReplicaLimit
import dev.kaleve.monet.core.ReviewLimit
import java.io.File
import dev.kaleve.monet.data.*
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class ReplicaWorker(private val ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx,params) {
    override suspend fun doWork() = withContext(Dispatchers.IO) {
        guard.withLock { transfer() }
    }

    private fun transfer(): Result {
        val prefs = ReplicaPreferences(ctx)
        val revision = prefs.revision
        if (!prefs.enabled) return Result.success()
        val settings = Settings(ctx)
        val connection = settings.connection() ?: return Result.success()
        fun stopped() = isStopped || !prefs.enabled || prefs.revision != revision || settings.generation != connection.generation
        if (stopped()) return Result.success()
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
            Result.success()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Unauthorized) {
            BackupState.rejected(settings,connection)
            Result.failure()
        } catch (e: Exception) {
            if (stopped()) return Result.success()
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
            if (e is ReplicaLimit || e is ReviewLimit || e is SecurityException || e is ApiError && e.status in 400..499) Result.failure()
            else Result.retry()
        }
    }

    companion object {
        private val guard = Mutex()
        private const val PERIOD = "replica-periodic"
        private const val ONCE = "replica-now"
        private fun constraints(ctx: Context): Constraints {
            val s = Settings(ctx)
            return Constraints.Builder().setRequiresCharging(s.chargingOnly)
                .setRequiredNetworkType(if (s.wifiOnly) NetworkType.UNMETERED else NetworkType.CONNECTED)
                .setRequiresStorageNotLow(true).build()
        }
        fun schedule(ctx: Context, policy: ExistingPeriodicWorkPolicy = ExistingPeriodicWorkPolicy.UPDATE) {
            val wm = WorkManager.getInstance(ctx)
            if (!ReplicaPreferences(ctx).enabled) {
                if (policy != ExistingPeriodicWorkPolicy.KEEP) {
                    wm.cancelUniqueWork(PERIOD)
                    wm.cancelUniqueWork(ONCE)
                }
                return
            }
            wm.enqueueUniquePeriodicWork(PERIOD,policy,PeriodicWorkRequestBuilder<ReplicaWorker>(6,TimeUnit.HOURS)
                .setConstraints(constraints(ctx)).build())
        }
        fun now(ctx: Context) {
            if (!ReplicaPreferences(ctx).enabled) return
            WorkManager.getInstance(ctx).enqueueUniqueWork(ONCE,ExistingWorkPolicy.REPLACE,
                OneTimeWorkRequestBuilder<ReplicaWorker>().setConstraints(constraints(ctx)).build())
        }
    }
}
