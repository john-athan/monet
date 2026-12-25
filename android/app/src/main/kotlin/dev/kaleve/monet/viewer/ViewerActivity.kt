package dev.kaleve.monet.viewer

import android.annotation.SuppressLint
import android.content.ClipData
import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.view.ViewGroup
import android.view.WindowInsets
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import dev.kaleve.device.TokenVault
import dev.kaleve.device.WebApp
import dev.kaleve.monet.R
import dev.kaleve.monet.data.Settings
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.util.ArrayList
import kotlin.concurrent.thread

/**
 * The viewer for files other apps hand over (VIEW, SEND, SEND_MULTIPLE): a plain WebView with the page from assets, and
 * every request to https://monet.viewer/ answered by [Router]. Nothing reaches the network and nothing is uploaded until
 * the page asks for the action. The task has its own affinity, so Back closes the viewer and returns to the sender.
 */
class ViewerActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var files: FileAccess
    private lateinit var library: Library
    private lateinit var router: Router
    private lateinit var editor: Editor
    private val webApp by lazy { WebApp(this) }

    private val picker = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree -> if (tree != null) granted(tree) }

    private val creator = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val uri = if (r.resultCode == Activity.RESULT_OK) r.data?.data else null
        thread(name = "viewer-create") {
            val ok = editor.finishPending(uri)
            runOnUiThread { if (ok && !isDestroyed) web.evaluateJavascript("window.monetViewer && window.monetViewer.reload()", null) }
        }
    }

    private val host = object : EditorHost {
        override fun open(file: File) = runOnUiThread {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.fromFile(file), this@ViewerActivity, ViewerActivity::class.java))
        }

        override fun launchCreate(name: String, mime: String) {
            val i = Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mime).putExtra(Intent.EXTRA_TITLE, name)
            runOnUiThread { try { creator.launch(i) } catch (_: Exception) { editor.finishPending(null) } }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val selection = sentText(intent) ?: intent.data?.takeIf { it.scheme == "file" }?.path?.let(::File)?.takeIf { Selection.owns(it, cacheDir) }
        val uris = selection?.let { listOf(Uri.fromFile(it)) } ?: sentUris(intent)
        if (uris.isEmpty()) { Toast.makeText(this, R.string.viewer_keine_datei, Toast.LENGTH_SHORT).show(); finish(); return }
        files = FileAccess(this)
        library = Library(this, uris, selection)
        router = Router(Bridge())
        editor = Editor(this, library, host)
        onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = askClose()
        })

        // a debug build can be inspected (timings, console); a release build never
        WebView.setWebContentsDebuggingEnabled(applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0)
        web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.blockNetworkLoads = true
            settings.setSupportZoom(false)
            settings.mediaPlaybackRequiresUserGesture = false // opening a recording is the gesture
            settings.domStorageEnabled = true
            settings.safeBrowsingEnabled = false
            webViewClient = Client()
            addJavascriptInterface(MonetAndroid(editor), "monetAndroid")
        }
        // Edge to edge is the default at this target: the page sits between the system bars instead of under them.
        val root = FrameLayout(this)
        root.addView(web, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        root.setOnApplyWindowInsetsListener { v, insets ->
            val b = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            v.setPadding(b.left, b.top, b.right, b.bottom)
            WindowInsets.CONSUMED
        }
        setContentView(root)
        // the WebView keeps its page over rotation (configChanges in the manifest); a fresh start loads it once
        if (savedInstanceState != null) web.restoreState(savedInstanceState) else {
            val style = Settings(this).style.takeIf { it in STYLES } ?: "monet"
            web.loadUrl("https://$VIEWER_HOST/viewer.html?style=$style&platform=android${if (selection != null) "&auswahl=1" else ""}")
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::web.isInitialized) web.saveState(outState)
    }

    /** Another app is in front: a video or a song does not go on behind it. */
    override fun onStop() {
        super.onStop()
        if (::web.isInitialized) web.evaluateJavascript("document.querySelectorAll('video,audio').forEach(m => m.pause())", null)
    }

    override fun onDestroy() {
        if (::web.isInitialized) { (web.parent as? ViewGroup)?.removeView(web); web.destroy() }
        if (::files.isInitialized) files.close()
        if (::editor.isInitialized) editor.close()
        webApp.close()
        super.onDestroy()
    }

    // ---- what the intent carries

    /** A selected or shared text as a file; null when the intent carries files. */
    private fun sentText(i: Intent): File? = try {
        when (i.action) {
            Intent.ACTION_PROCESS_TEXT -> Selection.write(i.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT), cacheDir)
            Intent.ACTION_SEND -> if (i.hasExtra(Intent.EXTRA_STREAM)) null else Selection.write(i.getCharSequenceExtra(Intent.EXTRA_TEXT), cacheDir)
            else -> null
        }
    } catch (_: java.io.IOException) { null }

    private fun sentUris(i: Intent): List<Uri> {
        val out = LinkedHashSet<Uri>()
        when (i.action) {
            Intent.ACTION_VIEW -> i.data?.let { out += it }
            Intent.ACTION_SEND -> i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)?.let { out += it }
            Intent.ACTION_SEND_MULTIPLE -> i.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)?.let { out += it }
        }
        if (out.isEmpty()) i.clipData?.let { c -> for (n in 0 until c.itemCount) c.getItemAt(n).uri?.let { out += it } }
        return out.toList()
    }

    // ---- the folder grant

    private fun granted(tree: Uri) {
        // the picker's own grant: write too when the provider gave it, so the folder's files can be edited; read otherwise
        try { contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION) }
        catch (_: SecurityException) { try { contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION) } catch (_: SecurityException) {} }
        thread(name = "viewer-widen") {
            val ok = library.widenTo(tree)
            runOnUiThread { if (ok && !isDestroyed) web.evaluateJavascript("monetViewer.reload()", null) }
        }
    }

    /** Back and `/act/close`: the page may refuse (unsaved changes) by answering false; anything else closes. */
    private fun askClose() {
        web.evaluateJavascript("window.monetViewer && window.monetViewer.closing()") { r -> if (r != "false" && !isFinishing) finish() }
    }

    // ---- the page and its requests

    private inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val u = request.url
            if (u.scheme != "https" || u.host != VIEWER_HOST) return answer(Reply(403, "text/plain", ByteArrayInputStream(ByteArray(0))))
            val reply = try { router.handle(u.encodedPath ?: "/", u.encodedQuery, request.requestHeaders.entries.firstOrNull { it.key.equals("range", true) }?.value) } catch (_: Exception) { Reply(500, "text/plain", ByteArrayInputStream(ByteArray(0))) }
            return answer(reply)
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = request.url.host != VIEWER_HOST || request.url.scheme != "https"
        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {}
    }

    private fun answer(r: Reply): WebResourceResponse {
        val text = r.mime.startsWith("text/") || r.mime == "application/json"
        return WebResourceResponse(r.mime, if (text) "utf-8" else null, r.status, REASONS[r.status] ?: "OK",
            (r.headers + ("Cache-Control" to "no-store")).toMutableMap(), r.body)
    }

    private inner class Bridge : Backend {
        override fun page(): InputStream? = try { assets.open("viewer.html") } catch (_: Exception) { null }
        override fun row(): Row = library.row()
        private fun uri(i: Int): Uri? = library.row().items.getOrNull(i)?.ref as? Uri
        override fun open(i: Int, start: Long, length: Long) = uri(i)?.let { files.open(it, start, length) }
        override fun mime(i: Int) = uri(i)?.let { files.mimeOf(it, library.row().items[i].name) } ?: Router.OCTET
        override fun image(i: Int, w: Int) = uri(i)?.let { files.image(it, w) }
        override fun thumb(i: Int, w: Int) = uri(i)?.let { files.thumb(it, library.row().items[i].name, w) }
        override fun pdfPages(i: Int) = uri(i)?.let { files.pdfPages(it) }
        override fun pdfPage(i: Int, p: Int, w: Int) = uri(i)?.let { files.pdfPage(it, p, w) }
        override val actions: Actions = Acts()
    }

    private inner class Acts : Actions {
        override fun close(force: Boolean): Act { runOnUiThread { if (force) finish() else askClose() }; return Act.ok() }
        override fun rename(i: Int, name: String) = editor.rename(i, name)
        override fun duplicate(i: Int) = editor.duplicate(i)
        override fun trash(i: Int) = editor.trash(i)
        override fun imageSave(i: Int, p: ImageSave) = editor.imageSave(i, p)

        override fun widen(): Act {
            if (!library.row().canWiden) return Act.no(getString(R.string.viewer_widen_fehler))
            val start = library.pickerStart()
            runOnUiThread { picker.launch(start) }
            return Act.ok("pending" to true)
        }

        override fun edit(i: Int): Act {
            val item = library.row().items.getOrNull(i) ?: return Act.no(Router.MSG_UNREADABLE)
            val own = item.ref as? Uri ?: return Act.no(Router.MSG_UNREADABLE)
            // a temporary file of ours has no Uri another app could read
            val uri = if (library.isSelection(own)) FileProvider.getUriForFile(this@ViewerActivity, "$packageName.auswahl", File(own.path!!)) else own
            val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, files.mimeOf(uri, item.name))
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            view.clipData = ClipData.newRawUri("", uri)
            val chooser = Intent.createChooser(view, getString(R.string.viewer_edit_titel))
                .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(ComponentName(this@ViewerActivity, ViewerActivity::class.java)))
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            return try { runOnUiThread { try { startActivity(chooser) } catch (_: Exception) {} }; Act.ok() } catch (_: Exception) { Act.no(getString(R.string.viewer_edit_fehler)) }
        }

        override fun upload(i: Int): Act {
            val item = library.row().items.getOrNull(i) ?: return Act.no(Router.MSG_UNREADABLE)
            val settings = Settings(this@ViewerActivity)
            return when (val r = Uploader(TokenVault(this@ViewerActivity), settings, files).upload(item)) {
                Uploaded.NotPaired -> Act.no(getString(R.string.viewer_nicht_verbunden))
                Uploaded.Failed -> Act.no(getString(R.string.viewer_upload_fehler))
                is Uploaded.Done -> {
                    val url = settings.server.trimEnd('/') + r.path
                    runOnUiThread { if (!isDestroyed) webApp.open(Uri.parse(url)) {} }
                    Act.ok("url" to url)
                }
            }
        }
    }

    private companion object {
        val STYLES = setOf("monet", "ernst", "magritte")
        val REASONS = mapOf(200 to "OK", 206 to "Partial Content", 403 to "Forbidden", 404 to "Not Found", 500 to "Internal Server Error")
    }
}
