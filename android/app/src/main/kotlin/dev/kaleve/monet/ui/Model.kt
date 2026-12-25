package dev.kaleve.monet.ui

import android.app.PendingIntent
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.provider.MediaStore
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.kaleve.device.*
import dev.kaleve.monet.core.*
import dev.kaleve.monet.data.*
import dev.kaleve.monet.work.BackupState
import dev.kaleve.monet.work.Engine
import dev.kaleve.monet.work.Scheduler
import dev.kaleve.monet.R
import android.os.SystemClock
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.util.Calendar

data class Status(
    val folders: List<Folder> = emptyList(),
    val pending: Int = 0,
    val waiting: List<Local> = emptyList(),
    val freeCount: Int = 0, val freePhotos: Int = 0, val freeVideos: Int = 0, val freeBytes: Long = 0,
    val todayPhotos: Int = 0, val todayVideos: Int = 0,
    val unmetered: Boolean = true, val charging: Boolean = false,
)

enum class PairError { Code, Server, Network, Rate }
class FreeRequest(val request: PendingIntent, val ids: List<Long>)
class CheckedPhotos(val generation: Long, val review: PhoneReview, val expires: Long)

/** Everything the screens read. Written on the main thread, computed on IO. */
class Model(private val ctx: Context) {
    val settings = Settings(ctx)
    private var store = SqlHashStore(ctx)

    var style by mutableStateOf(Styles.of(settings.style))
    var paired by mutableStateOf(settings.connection() != null)
    var hasAccess by mutableStateOf(Media.hasAccess(ctx))
    /** Only the photos the user picked (Android 14+). */
    var partial by mutableStateOf(hasAccess && !Media.hasFullAccess(ctx))
    /** Android no longer shows the permission dialog; only the app settings can grant access. */
    var blocked by mutableStateOf(false)
    var status by mutableStateOf(Status())
    var folderRevision by mutableStateOf(0L)
        private set
    var wifiOnly by mutableStateOf(settings.wifiOnly)
    var chargingOnly by mutableStateOf(settings.chargingOnly)
    var lastBackupAt by mutableStateOf(settings.lastBackupAt)
    /** null while unknown */
    var connected by mutableStateOf<Boolean?>(null)
    var message by mutableStateOf<Int?>(null)
    var freeing by mutableStateOf(false)
    var review by mutableStateOf<CheckedPhotos?>(null)
        private set
    var progress by mutableStateOf<Pair<Int,Int>?>(null)
        private set
    private var cleanup: Job? = null

    suspend fun pair(serverRaw: String, codeRaw: String, choices: Set<String>): PairError? {
        val server = normalizeServer(serverRaw) ?: return PairError.Server
        val generation = settings.generation
        val err = withContext(Dispatchers.IO) {
            try {
                val token = Api(server).claim(normalizeCode(codeRaw))
                check(settings.changePairing(generation, server, token, choices))
                null
            } catch (e: ApiError) {
                if (e.status == 429) PairError.Rate else PairError.Code
            } catch (_: Exception) {
                PairError.Network
            }
        }
        if (err != null) return err
        store = SqlHashStore(ctx)
        clearStatus()
        BackupState.unauthorized.value = false
        paired = true
        Scheduler.configure(ctx); Scheduler.kick(ctx)
        return null
    }

    private fun clearStatus() {
        status = Status()
        style = Styles.of(settings.style)
        lastBackupAt = 0
        connected = null
        message = null
        cancelReview()
        freeing = false
    }

    suspend fun unpair() {
        val generation = settings.generation
        Scheduler.cancelAll(ctx)
        withContext(Dispatchers.IO) { settings.changePairing(generation) }
        clearStatus()
        paired = false
    }

    fun setFolder(f: Folder, on: Boolean) {
        cancelReview()
        settings.setFolder(f, on)
        folderRevision++
        status = status.copy(folders = status.folders.map { if (it.id == f.id) it.copy(on = on) else it })
        if (on) Scheduler.kick(ctx)
    }
    fun setWifi(v: Boolean) { wifiOnly = v; settings.wifiOnly = v; Scheduler.configure(ctx) }
    fun setCharging(v: Boolean) { chargingOnly = v; settings.chargingOnly = v; Scheduler.configure(ctx) }

    suspend fun checkServer() {
        val connection = settings.connection() ?: return
        var theme = ""
        val result = withContext(Dispatchers.IO) {
            try { theme = connection.api.status().optString("theme"); true }
            catch (_: Unauthorized) { BackupState.rejected(settings,connection); false }
            catch (_: Exception) { false }
        }
        settings.whileCurrent(connection.generation) {
            connected = result
            if (theme.isNotEmpty()) { settings.style = theme; style = Styles.of(theme) }
        }
    }

    suspend fun refresh() {
        val generation = settings.generation
        val revision = folderRevision
        hasAccess = Media.hasAccess(ctx)
        partial = hasAccess && !Media.hasFullAccess(ctx)
        if (Media.hasFullAccess(ctx)) blocked = false
        lastBackupAt = settings.lastBackupAt
        if (!paired) return
        val updated = withContext(Dispatchers.IO) { compute(store, generation) }
        if (settings.generation == generation && revision == folderRevision) status = updated
    }

    private fun compute(store: SqlHashStore, generation: Long): Status {
        val locals = Media.scan(ctx.contentResolver)
        // Rows deleted from the phone no longer belong in the store.
        val live = locals.map { it.id }.toHashSet()
        if (locals.isNotEmpty()) store.remove(store.all().filter { it.id !in live }.map { it.id })

        val saved = if (Media.hasFullAccess(ctx)) settings.savedFolders() else emptyMap()
        val folders = photoFolders(locals, saved, settings::folderOn)
        settings.rememberEnabled(generation, folders)
        val enabled = folders.filter { it.on }.map { it.id }.toSet()
        val todo = pending(locals, enabled, store)
        val conf = confirmed(locals, store, enabled)
        val dayStart = Calendar.getInstance().apply { set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0) }.timeInMillis
        val today = store.all().filter { it.onServer && it.uploadedAt >= dayStart }
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        val unmetered = cm.getNetworkCapabilities(cm.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true
        val charging = ctx.getSystemService(BatteryManager::class.java).isCharging
        return Status(
            folders = folders, pending = todo.size, waiting = todo.take(3),
            freeCount = conf.size, freePhotos = conf.count { !it.first.video }, freeVideos = conf.count { it.first.video },
            freeBytes = conf.sumOf { it.first.size },
            todayPhotos = today.count { !it.video }, todayVideos = today.count { it.video },
            unmetered = unmetered, charging = charging,
        )
    }

    fun cancelReview() {
        cleanup?.cancel()
        cleanup = null
        progress = null
        review = null
    }

    /** Review first. On confirmation, run the checks again for exactly that selection. */
    fun checkPhotos(scope: CoroutineScope, choice: CheckedPhotos? = null, includeSingle: Boolean = false,
                    open: ((FreeRequest) -> kotlin.Unit)? = null) {
        if (freeing || !paired || cleanup != null || review !== choice) return
        val current = store
        review = null
        message = null
        progress = 0 to 0
        cleanup = scope.launch {
            try {
                val connection = withContext(Dispatchers.IO) { settings.connection() } ?: throw IOException()
                fun active() {
                    ensureActive()
                    if (settings.generation != connection.generation) throw CancellationException()
                }
                active()
                val engine = Engine(ctx.contentResolver,settings,current,connection.api)
                fun server(ids: List<String>): PhotoReceipts {
                    active()
                    return connection.api.recoverable(ids)
                }
                fun hash(local: Local): String? {
                    active()
                    return try { engine.hash(local, requireOriginal=true, check=::active) }
                    catch (_: IOException) { null }
                    catch (_: SecurityException) { null }
                    catch (_: UnsupportedOperationException) { null }
                }
                fun tick(i: Int, total: Int) {
                    active()
                    progress = i to total
                }
                if (choice == null) {
                    val result = withContext(Dispatchers.IO) {
                        val locals = Media.scan(ctx.contentResolver)
                        val enabled = locals.distinctBy { it.bucketId }.filter { settings.folderOn(it.bucketId, it.bucket) }
                            .map { it.bucketId }.toSet()
                        val conf = confirmed(locals,current,enabled).take(MAX_DELETE)
                        var left = MAX_BYTES
                        val batch = conf.takeWhile { (file,_) ->
                            val include = left == MAX_BYTES || file.size <= left
                            left -= file.size
                            include
                        }
                        tick(0,batch.size)
                        reviewPhone(batch,::server,::hash) { tick(it,batch.size) }
                    }
                    active()
                    if (result.files.isEmpty()) message = R.string.frei_nichts
                    else review = CheckedPhotos(connection.generation,result,SystemClock.elapsedRealtime()+90_000)
                } else {
                    val req = withContext(Dispatchers.IO) {
                        if (choice.generation != connection.generation || SystemClock.elapsedRealtime() >= choice.expires)
                            return@withContext null
                        val n = choice.review.selected(includeSingle).size
                        tick(0,n)
                        val selected = choice.review.confirm(includeSingle,::server,::hash) { tick(it,n) }
                            ?: return@withContext null
                        val live = Media.scan(ctx.contentResolver).associateBy { it.id }
                        if (selected.any { live[it.id] != it || !settings.folderOn(it.bucketId,it.bucket) })
                            return@withContext null
                        active()
                        val pi = MediaStore.createDeleteRequest(ctx.contentResolver, selected.map(Media::uriOf))
                        FreeRequest(pi,selected.map { it.id })
                    }
                    active()
                    if (req == null || !paired) message = R.string.frei_erneut
                    else open?.invoke(req)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                message = if (e.status == 404) R.string.frei_alt else R.string.frei_offline
            } catch (_: Exception) {
                message = R.string.frei_offline
            } finally {
                if (cleanup == coroutineContext[Job]) {
                    cleanup = null
                    progress = null
                }
            }
        }
    }

    suspend fun finishFree(ids: List<Long>) { withContext(Dispatchers.IO) { store.remove(ids) }; refresh() }

    companion object {
        private const val MAX_DELETE = 1000
        private const val MAX_BYTES = 1L shl 30
    }
}
