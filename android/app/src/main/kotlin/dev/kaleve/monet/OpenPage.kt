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
import androidx.browser.customtabs.CustomTabsCallback
import androidx.browser.customtabs.CustomTabsService
import androidx.browser.customtabs.CustomTabsSession
import dev.kaleve.device.TokenVault
import dev.kaleve.monet.core.*
import dev.kaleve.monet.data.*
import dev.kaleve.monet.work.BackupState
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/**
 * The open library page, and what only the phone can tell it: which photos wait for their backup. The page shows them
 * in their place with a mark (app/docs/phone.md). The browser carries the messages; it allows them because the server's
 * assetlinks.json names this app with use_as_origin. While the page is open the browser also holds on to our process,
 * so the ContentObserver of [MonetApp] sees a new photo at once.
 */
object OpenPage : CustomTabsCallback() {
    /** The page shows the newest ones; behind them the backup screen has the count. */
    private const val MAX = 60
    private const val PREVIEW = 360

    private lateinit var app: Context
    private lateinit var origin: Uri
    private var session: CustomTabsSession? = null
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val changes = Channel<Unit>(Channel.CONFLATED)
    private var feed: Job? = null

    fun opened(ctx: Context, page: Uri, s: CustomTabsSession) {
        app = ctx.applicationContext; session = s
        origin = Uri.Builder().scheme(page.scheme).encodedAuthority(page.encodedAuthority).build()
    }

    /** Something on the phone is different: a photo, a finished upload. Cheap, and nothing happens without a page. */
    fun changed() { changes.trySend(Unit) }

    override fun onNavigationEvent(event: Int, extras: Bundle?) {
        if (event == NAVIGATION_FINISHED) session?.requestPostMessageChannel(origin, origin, Bundle())
        if (event == TAB_SHOWN) changed()
    }

    /** Also after a reload: a new page knows nothing, so everything is told again. */
    override fun onMessageChannelReady(extras: Bundle?) {
        feed?.cancel()
        feed = scope.launch {
            launch { BackupState.running.collect { changed() } }
            val sent = HashSet<String>()
            while (tell(sent)) { changes.receive(); delay(400) }
            coroutineContext.cancelChildren()
        }
    }

    /** False once the page is gone. */
    private suspend fun tell(sent: MutableSet<String>): Boolean {
        val waiting = waiting()
        val list = JSONObject().put("ids", JSONArray(waiting.map { it.id })).put("why", why())
        if (!post(list)) return false
        for (l in waiting) {
            if (l.version in sent) continue
            currentCoroutineContext().ensureActive()
            val pic = preview(l) ?: continue  // still being written: the next change brings it
            if (!post(pic)) return false
            sent += l.version
        }
        return true
    }

    private fun waiting(): List<Local> {
        if (TokenVault(app).load() == null || !Media.hasAccess(app)) return emptyList()
        val settings = Settings(app)
        val locals = Media.scan(app.contentResolver)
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

    private fun post(o: JSONObject): Boolean =
        try { session?.postMessage(o.toString(), null) == CustomTabsService.RESULT_SUCCESS } catch (_: Exception) { false }
}
