package dev.kaleve.monet.ui

import android.app.PendingIntent
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import dev.kaleve.device.*
import dev.kaleve.monet.core.*
import dev.kaleve.monet.data.*
import dev.kaleve.monet.work.BackupState
import dev.kaleve.monet.work.Engine
import dev.kaleve.monet.work.Scheduler
import dev.kaleve.monet.R
import java.io.IOException
import java.util.Calendar
import java.util.concurrent.CancellationException
import kotlin.properties.Delegates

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

/** Everything the screens read. Written on the main thread, computed off it; [changed] follows every change. */
class Model(private val ctx: Context, private val changed: () -> kotlin.Unit) {
    private fun <T> state(initial: T) = Delegates.observable(initial) { _, old, new -> if (old != new) changed() }

    val settings = Settings(ctx)
    private var store = SqlHashStore(ctx)
    private val main = Handler(Looper.getMainLooper())

    var style by state(Styles.of(settings.style))
    var paired by state(settings.connection() != null)
    var hasAccess by state(Media.hasAccess(ctx))
    /** Only the photos the user picked (Android 14+). */
    var partial by state(hasAccess && !Media.hasFullAccess(ctx))
    /** Android no longer shows the permission dialog; only the app settings can grant access. */
    var blocked by state(false)
    var status by state(Status())
    var folderRevision by state(0L)
        private set
    var wifiOnly by state(settings.wifiOnly)
    var chargingOnly by state(settings.chargingOnly)
    /** The switches are on the page Geräte; this screen only leads there. */
    var onPage by state(settings.pageHasSwitches)
    var lastBackupAt by state(settings.lastBackupAt)
    /** null while unknown */
    var connected by state<Boolean?>(null)
    var message by state<Int?>(null)
    var freeing by state(false)
    var review by state<CheckedPhotos?>(null)
        private set
    var progress by state<Pair<Int,Int>?>(null)
        private set
    private var cleanup: Cleanup? = null
    private var asked = 0

    /** A running check of the photos; cancelled when the user leaves or changes what it is about. */
    private class Cleanup { @Volatile var cancelled = false }

    fun pair(serverRaw: String, codeRaw: String, choices: Set<String>, done: (PairError?) -> kotlin.Unit) {
        val server = normalizeServer(serverRaw) ?: return done(PairError.Server)
        val generation = settings.generation
        Bg.load({
            try {
                val token = Api(server).claim(normalizeCode(codeRaw))
                check(settings.changePairing(generation, server, token, choices))
                null
            } catch (e: ApiError) {
                if (e.status == 429) PairError.Rate else PairError.Code
            } catch (_: Exception) {
                PairError.Network
            }
        }) { err ->
            if (err == null) {
                store = SqlHashStore(ctx)
                clearStatus()
                BackupState.unauthorized.value = false
                paired = true
                Scheduler.configure(ctx); Scheduler.kick(ctx)
            }
            done(err)
        }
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

    fun unpair() {
        val generation = settings.generation
        Scheduler.cancelAll(ctx)
        Bg.load({ settings.changePairing(generation) }) {
            clearStatus()
            paired = false
        }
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

    fun checkServer() {
        val connection = settings.connection() ?: return
        Bg.load({
            var theme = ""
            val result = try { theme = connection.api.status().optString("theme"); true }
                catch (_: Unauthorized) { BackupState.rejected(settings,connection); false }
                catch (_: Exception) { false }
            result to theme
        }) { (result, theme) ->
            settings.whileCurrent(connection.generation) {
                connected = result
                if (theme.isNotEmpty()) { settings.style = theme; style = Styles.of(theme) }
            }
        }
    }

    /** Only the latest of several asks lands. */
    fun refresh(then: () -> kotlin.Unit = {}) {
        val mine = ++asked
        val generation = settings.generation
        val revision = folderRevision
        hasAccess = Media.hasAccess(ctx)
        partial = hasAccess && !Media.hasFullAccess(ctx)
        if (Media.hasFullAccess(ctx)) blocked = false
        lastBackupAt = settings.lastBackupAt
        // the page may have moved the switches meanwhile
        wifiOnly = settings.wifiOnly; chargingOnly = settings.chargingOnly; onPage = settings.pageHasSwitches
        if (!paired) return then()
        val current = store
        Bg.load({ compute(current, generation) }) { updated ->
            if (mine != asked) return@load
            if (settings.generation == generation && revision == folderRevision) status = updated
            then()
        }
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
        cleanup?.cancelled = true
        cleanup = null
        progress = null
        review = null
    }

    /** Review first. On confirmation, run the checks again for exactly that selection. */
    fun checkPhotos(choice: CheckedPhotos? = null, includeSingle: Boolean = false,
                    open: ((FreeRequest) -> kotlin.Unit)? = null) {
        if (freeing || !paired || cleanup != null || review !== choice) return
        val current = store
        val job = Cleanup()
        cleanup = job
        review = null
        message = null
        progress = 0 to 0
        Bg.load({ runCatching { examine(job, current, choice, includeSingle) } }) { outcome ->
            if (job.cancelled || cleanup !== job) return@load
            cleanup = null
            progress = null
            outcome.onSuccess { result ->
                when (result) {
                    is CheckedPhotos -> review = result
                    is FreeRequest -> if (paired) open?.invoke(result) else message = R.string.frei_erneut
                    is Int -> message = result
                }
            }.onFailure { e ->
                message = if (e is ApiError && e.status == 404) R.string.frei_alt else R.string.frei_offline
            }
        }
    }

    /** A [CheckedPhotos] to show, a [FreeRequest] to ask Android with, or the message to say. */
    private fun examine(job: Cleanup, current: SqlHashStore, choice: CheckedPhotos?, includeSingle: Boolean): Any {
        val connection = settings.connection() ?: throw IOException()
        fun active() {
            if (job.cancelled || settings.generation != connection.generation) throw CancellationException()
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
            catch (e: CancellationException) { throw e }
            catch (_: IOException) { null }
            catch (_: SecurityException) { null }
            catch (_: UnsupportedOperationException) { null }
        }
        fun tick(i: Int, total: Int) {
            active()
            main.post { if (!job.cancelled) progress = i to total }
        }
        if (choice == null) {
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
            val result = reviewPhone(batch,::server,::hash) { tick(it,batch.size) }
            active()
            return if (result.files.isEmpty()) R.string.frei_nichts
                else CheckedPhotos(connection.generation,result,SystemClock.elapsedRealtime()+90_000)
        }
        if (choice.generation != connection.generation || SystemClock.elapsedRealtime() >= choice.expires)
            return R.string.frei_erneut
        val n = choice.review.selected(includeSingle).size
        tick(0,n)
        val selected = choice.review.confirm(includeSingle,::server,::hash) { tick(it,n) }
            ?: return R.string.frei_erneut
        val live = Media.scan(ctx.contentResolver).associateBy { it.id }
        if (selected.any { live[it.id] != it || !settings.folderOn(it.bucketId,it.bucket) })
            return R.string.frei_erneut
        active()
        val pi = MediaStore.createDeleteRequest(ctx.contentResolver, selected.map(Media::uriOf))
        return FreeRequest(pi,selected.map { it.id })
    }

    fun expireReview(check: CheckedPhotos) {
        if (review !== check) return
        cancelReview()
        message = R.string.frei_erneut
    }

    fun finishFree(ids: List<Long>) { val current = store; Bg.load({ current.remove(ids) }) { refresh() } }

    companion object {
        private const val MAX_DELETE = 1000
        private const val MAX_BYTES = 1L shl 30
    }
}
