package dev.kaleve.monet

import android.content.Context
import android.graphics.Bitmap
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Bundle
import android.util.Base64
import android.util.Size
import dev.kaleve.device.TabCallback
import dev.kaleve.device.TabSession
import dev.kaleve.device.TokenVault
import dev.kaleve.monet.core.*
import dev.kaleve.monet.data.*
import dev.kaleve.monet.work.BackupState
import dev.kaleve.monet.work.ReplicaTask
import dev.kaleve.monet.work.Scheduler
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The open library page, and what only the phone can tell it: which photos wait for their backup, and what this phone
 * backs up. The page shows the photos in their place with a mark and carries the switches, whose changes come back
 * here (app/docs/phone.md). The browser carries the messages; it allows them because the server's assetlinks.json names
 * this app with use_as_origin. While the page is open the browser also holds on to our process,
 * so the ContentObserver of [MonetApp] sees a new photo at once.
 */
object OpenPage : TabCallback() {
    /** The page shows the newest ones; behind them the backup screen has the count. */
    private const val MAX = 60
    private const val PREVIEW = 360

    private lateinit var app: Context
    private lateinit var origin: Uri
    @Volatile private var session: TabSession? = null

    /** One thread tells the page, so messages keep their order. */
    private val teller = Executors.newSingleThreadScheduledExecutor()
    private val due = AtomicBoolean()
    /** The versions this page has a preview of; null while no page listens. Touched on [teller] only. */
    private var sent: HashSet<String>? = null
    private var progress: AutoCloseable? = null
    /** What the page last heard about the switches. Touched on [teller] only. */
    private var said = ""

    fun opened(ctx: Context, page: Uri, s: TabSession) {
        app = ctx.applicationContext; session = s
        origin = Uri.Builder().scheme(page.scheme).encodedAuthority(page.encodedAuthority).build()
    }

    /** Something on the phone is different: a photo, a finished upload. Cheap, and nothing happens without a page. */
    fun changed() {
        // several changes close together are told once
        if (due.compareAndSet(false, true)) teller.schedule({ due.set(false); tell() }, 400, TimeUnit.MILLISECONDS)
    }

    override fun onNavigationEvent(event: Int, extras: Bundle?) {
        if (event == NAVIGATION_FINISHED) session?.requestPostMessageChannel(origin, origin)
        if (event == TAB_SHOWN) changed()
    }

    /** Also after a reload: a new page knows nothing, so everything is told again. */
    override fun onMessageChannelReady(extras: Bundle?) {
        teller.execute {
            sent = HashSet(); said = ""
            if (progress == null) progress = BackupState.running.watch { changed() }
            tell()
        }
    }

    /** A switch the page moved. The answer is the state as it is now, also when nothing could be done. */
    override fun onPostMessage(message: String) {
        teller.execute {
            try {
                val settings = Settings(app)
                settings.pageHasSwitches = true
                if (obeys(settings)) JSONObject(message).optJSONObject("set")?.let { set(settings, it) }
            } catch (e: Exception) {
                android.util.Log.w("Monet", "the open page asked for something odd", e)
            }
            said = ""
            tell()
        }
    }

    /** Only the page of the server this phone is paired with: one of an earlier server may still be open. */
    private fun obeys(settings: Settings): Boolean =
        TokenVault(app).load() != null && Uri.parse(settings.server).let { it.scheme == origin.scheme && it.encodedAuthority == origin.encodedAuthority }

    private fun set(settings: Settings, o: JSONObject) {
        val on = o.optBoolean("on")
        when (o.getString("what")) {
            "folder" -> {
                val id = o.getString("id").toLong()
                val folder = folders(settings, Media.scan(app.contentResolver)).firstOrNull { it.id == id } ?: return
                settings.setFolder(folder, on)
                if (on) Scheduler.kick(app)
            }
            "wifi" -> { settings.wifiOnly = on; Scheduler.configure(app) }
            "power" -> { settings.chargingOnly = on; Scheduler.configure(app) }
            "copies" -> {
                ReplicaPreferences(app).enabled = on
                ReplicaTask.schedule(app)
                ReplicaTask.now(app)
            }
            "forget" -> {
                val prefs = ReplicaPreferences(app)
                prefs.sources.firstOrNull { it.id == o.getString("id") }?.let(prefs::remove)
                ReplicaTask.now(app)
            }
        }
    }

    private fun folders(settings: Settings, locals: List<Local>): List<Folder> =
        photoFolders(locals, if (Media.hasFullAccess(app)) settings.savedFolders() else emptyMap(), settings::folderOn)

    /** Everything the page needs for its switches; null without a pairing. */
    private fun phone(settings: Settings, locals: List<Local>): JSONObject? {
        val connection = settings.connection() ?: return null
        val prefs = ReplicaPreferences(app)
        return JSONObject().put("device", device(settings, connection))
            .put("access", if (Media.hasFullAccess(app)) "all" else if (Media.hasAccess(app)) "some" else "none")
            .put("folders", JSONArray(folders(settings, locals).map {
                JSONObject().put("id", it.id.toString()).put("name", it.name).put("photos", it.photos).put("videos", it.videos).put("on", it.on)
            }))
            .put("wifi", settings.wifiOnly).put("power", settings.chargingOnly).put("copies", prefs.enabled)
            .put("private", JSONArray(prefs.sources.map { JSONObject().put("id", it.id).put("name", it.name) }))
            .put("report", prefs.report)
    }

    /** Which of the account's devices this phone is. Pairings from before 0.10 never heard it: asked once. */
    private fun device(settings: Settings, connection: Settings.Connection): Long {
        if (settings.device == 0L) try {
            val id = ReplicaClient(connection.api) { false }.request("plans").optLong("device")
            settings.whileCurrent(connection.generation) { settings.device = id }
        } catch (_: Exception) { /* offline, or an older server: asked again with the next change */ }
        return settings.device
    }

    private fun tell() {
        val known = sent ?: return
        try {
            val settings = Settings(app)
            val locals = if (TokenVault(app).load() != null && Media.hasAccess(app)) Media.scan(app.contentResolver) else emptyList()
            val phone = JSONObject().put("phone", phone(settings, locals) ?: JSONObject.NULL)
            if (phone.toString() != said) {
                if (!post(phone)) return gone()
                said = phone.toString()
            }
            val waiting = waiting(settings, locals)
            val list = JSONObject().put("ids", JSONArray(waiting.map { it.id })).put("why", why())
            if (!post(list)) return gone()
            for (l in waiting) {
                if (l.version in known) continue
                val pic = preview(l) ?: continue  // still being written: the next change brings it
                if (!post(pic)) return gone()
                known += l.version
            }
        } catch (e: Exception) {
            android.util.Log.w("Monet", "telling the open page failed", e)
        }
    }

    private fun gone() {
        sent = null
        progress?.close()
        progress = null
    }

    private fun waiting(settings: Settings, locals: List<Local>): List<Local> {
        if (locals.isEmpty()) return emptyList()
        val on = locals.distinctBy { it.bucketId }.filter { settings.folderOn(it.bucketId, it.bucket) }.map { it.bucketId }.toSet()
        val seen = MemoryHashStore().apply { SqlHashStore(app).all().forEach(::put) }  // one read instead of one per photo
        return newest(pending(locals, on, seen), MAX)
    }

    private fun why(): String {
        val s = Settings(app)
        val cm = app.getSystemService(ConnectivityManager::class.java)
        val unmetered = cm.getNetworkCapabilities(cm.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED) == true
        return whyWaiting(BackupState.running.value != null, s.wifiOnly, unmetered, s.chargingOnly, app.getSystemService(BatteryManager::class.java).isCharging)
    }

    private fun preview(l: Local): JSONObject? = try {
        val bmp = app.contentResolver.loadThumbnail(Media.uriOf(l), Size(PREVIEW, PREVIEW), null)
        val bytes = ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.WEBP_LOSSY, 70, it) }.toByteArray()
        JSONObject().put("id", l.id).put("at", l.shownMs).put("video", l.video).put("w", bmp.width).put("h", bmp.height)
            .put("src", "data:image/webp;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP))
    } catch (_: Exception) { null }

    private fun post(o: JSONObject): Boolean = session?.postMessage(o.toString()) == TabSession.MESSAGE_SENT
}
