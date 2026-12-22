package dev.kaleve.monet.viewer

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.Paint
import android.media.ExifInterface
import android.net.Uri
import android.provider.DocumentsContract
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/** What the activity does for the editor: it owns the main thread, the WebView and the activity results. */
interface EditorHost {
    /** Asks for a place to put [name] (ACTION_CREATE_DOCUMENT); the answer comes back through [Editor.finishPending]. */
    fun launchCreate(name: String, mime: String)
    /** Shows a temporary file (an attachment) in a viewer of its own. */
    fun open(file: File)
}

/**
 * Writing and file actions of "Editing" in app/docs/viewer.md. Every method blocks on the provider and is meant for a
 * request or binder thread. New bytes always go to a temporary file in the cache first, so a failed encode or upload
 * never truncates the original; only then are they copied over it.
 */
class Editor(ctx: Context, private val library: Library, private val host: EditorHost) {
    private val cr = ctx.contentResolver
    private val cache = ctx.cacheDir
    // one folder per viewer: an attachment opens a second one over the mail's, and neither may clear the other's away
    private val tmp = File(File(cache, "viewer-edit").also { all ->
        all.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000L }?.forEach { it.deleteRecursively() }
    }, UUID.randomUUID().toString()).also { it.mkdirs() }

    private class Session(val i: Int, val size: Long, val mtime: Long, val copy: String, val file: File)
    private class Pending(val file: File, val name: String)

    private val sessions = ConcurrentHashMap<String, Session>()
    @Volatile private var pending: Pending? = null

    fun close() { sessions.clear(); pending = null; tmp.deleteRecursively() }

    // ---- window.monetAndroid

    /** A token for [i], "" when it may not be written: unknown row, or a read only file without a [copy] name. */
    fun begin(i: Int, size: Long, mtime: Long, copy: String): String {
        val item = library.row().items.getOrNull(i) ?: return ""
        if (item.ref !is Uri) return ""
        if (copy.isEmpty() && !item.w && !library.isSelection(item.ref)) return ""
        if (copy.isNotEmpty() && !validName(copy)) return ""
        val token = UUID.randomUUID().toString()
        val f = File(tmp, token)
        try { f.createNewFile() } catch (_: Exception) { return "" }
        sessions[token] = Session(i, size, mtime, copy, f)
        return token
    }

    fun chunk(token: String, base64: String): Boolean {
        val s = sessions[token] ?: return false
        return try { FileOutputStream(s.file, true).use { it.write(Base64.decode(base64, Base64.DEFAULT)) }; true } catch (_: Exception) { false }
    }

    /** Instead of [commit]: the bytes are not kept, only shown. */
    fun open(token: String): String {
        val s = sessions.remove(token) ?: return Act.no(Msg.FAILED).toJson()
        val to = if (s.copy.isEmpty()) null else Selection.place(cache, s.copy)
        if (to == null || !s.file.renameTo(to)) { s.file.delete(); return Act.no(Msg.FAILED).toJson() }
        host.open(to)
        return Act.ok("name" to s.copy).toJson()
    }

    fun commit(token: String): String {
        val s = sessions.remove(token) ?: return Act.no(Msg.FAILED).toJson()
        var keep = false
        val act = try {
            val item = library.row().items.getOrNull(s.i)
            val uri = item?.ref as? Uri
            when {
                item == null || uri == null -> Act.no(Router.MSG_UNREADABLE)
                // a copy never touches the original, so a changed original is no reason to refuse it
                s.copy.isEmpty() && library.fresh(uri).let { changedOnDisk(s.size, s.mtime, it.size, it.mtime) } ->
                    Act(false, Msg.CONFLICT, listOf("conflict" to true))
                else -> store(s.i, s.file, s.copy.isEmpty(), s.copy.ifEmpty { item.name }, mimeOf(s.copy.ifEmpty { item.name })).also { keep = pending?.file == s.file }
            }
        } catch (_: Exception) { Act.no(Msg.FAILED) } finally { if (!keep) s.file.delete() }
        return act.toJson()
    }

    /** The user chose a place for the pending copy (null: cancelled). True when the file was written. */
    fun finishPending(uri: Uri?): Boolean {
        val p = pending ?: return false
        pending = null
        return try {
            uri != null && (cr.openOutputStream(uri, "wt")?.use { o -> p.file.inputStream().use { it.copyTo(o) }; true } ?: false)
        } catch (_: Exception) { false } finally { p.file.delete() }
    }

    // ---- file actions

    fun rename(i: Int, name: String): Act {
        val uri = uriOf(i) ?: return Act.no(Router.MSG_UNREADABLE)
        if (library.isSelection(uri)) {
            if (!validName(name)) return Act.no(Msg.FAILED)
            return if (library.renameSelection(uri, name)) Act.ok("i" to 0) else Act.no(Msg.FAILED)
        }
        library.writableFolder() ?: return Act.no(Msg.NEEDS_FOLDER)
        val old = library.row().items[i].name
        if (name == old) return Act.ok("i" to i)
        if (library.names()?.contains(name) == true) return Act.no(Msg.NAME_TAKEN)
        return try {
            val made = DocumentsContract.renameDocument(cr, uri, name) ?: return Act.no(Msg.FAILED)
            val real = library.displayName(made) ?: name
            Act.ok("i" to indexOf(library.reread(real), real))
        } catch (_: Exception) { Act.no(Msg.FAILED) }
    }

    fun duplicate(i: Int): Act {
        val uri = uriOf(i) ?: return Act.no(Router.MSG_UNREADABLE)
        val folder = library.writableFolder() ?: return Act.no(Msg.NEEDS_FOLDER)
        val old = library.row().items[i].name
        val taken = library.names() ?: emptySet()
        val name = duplicateName(old) { it in taken }
        return try {
            val made = DocumentsContract.createDocument(cr, folder, mimeOf(old), name) ?: return Act.no(Msg.FAILED)
            try {
                cr.openInputStream(uri)!!.use { src -> cr.openOutputStream(made, "wt")!!.use { src.copyTo(it) } }
            } catch (e: Exception) { try { DocumentsContract.deleteDocument(cr, made) } catch (_: Exception) {}; throw e }
            val real = library.displayName(made) ?: name
            Act.ok("i" to indexOf(library.reread(real), real))
        } catch (_: Exception) { Act.no(Msg.FAILED) }
    }

    fun trash(i: Int): Act {
        val uri = uriOf(i) ?: return Act.no(Router.MSG_UNREADABLE)
        library.writableFolder() ?: return Act.no(Msg.NEEDS_FOLDER)
        return try {
            if (!DocumentsContract.deleteDocument(cr, uri)) return Act.no(Msg.FAILED)
            val row = library.reread(null)
            Act.ok("i" to i.coerceAtMost(row.items.size - 1).coerceAtLeast(0))
        } catch (_: Exception) { Act.no(Msg.FAILED) }
    }

    // ---- /act/imagesave

    fun imageSave(i: Int, p: ImageSave): Act {
        val item = library.row().items.getOrNull(i) ?: return Act.no(Router.MSG_UNREADABLE)
        val uri = item.ref as? Uri ?: return Act.no(Router.MSG_UNREADABLE)
        val out = File(tmp, "img-" + UUID.randomUUID())
        var keep = false
        try {
            // ImageDecoder applies the EXIF orientation, so rot counts from the picture as it looks
            val src = ImageDecoder.decodeBitmap(ImageDecoder.createSource(cr, uri)) { dec, _, _ -> dec.allocator = ImageDecoder.ALLOCATOR_SOFTWARE }
            val target = imageTarget(item.name, src.hasAlpha())
            val plan = planImage(src.width, src.height, p)
            if (plan.outW.toLong() * plan.outH > 150_000_000L) return Act.no(Msg.TOO_BIG)
            val bmp = Bitmap.createBitmap(plan.outW, plan.outH, Bitmap.Config.ARGB_8888)
            if (target.format == ImgFormat.JPEG) bmp.eraseColor(0xFFFFFFFF.toInt())
            val m = Matrix().apply {
                postTranslate(-src.width / 2f, -src.height / 2f); postRotate(plan.degrees); postScale(plan.scale, plan.scale); postTranslate(plan.tx, plan.ty)
            }
            Canvas(bmp).drawBitmap(src, m, Paint().apply { isFilterBitmap = true })
            src.recycle()
            FileOutputStream(out).use { o ->
                if (!bmp.compress(if (target.format == ImgFormat.JPEG) Bitmap.CompressFormat.JPEG else Bitmap.CompressFormat.PNG, if (target.format == ImgFormat.JPEG) 92 else 100, o)) return Act.no(Msg.FAILED)
            }
            bmp.recycle()
            if (target.format == ImgFormat.JPEG) copyExif(uri, out, plan.outW, plan.outH)
            val replace = !p.copy && !target.convert && item.w
            val name = if (replace) item.name else if (target.convert) target.name else splitName(item.name).let { (stem, ext) -> "$stem Kopie$ext" }
            val answer = store(i, out, replace, name, target.format.mime)
            keep = pending?.file == out
            return answer
        } catch (_: OutOfMemoryError) { return Act.no(Msg.TOO_BIG)
        } catch (_: Exception) { return Act.no(Msg.FAILED)
        } finally { if (!keep) out.delete() }
    }

    /**
     * Keeps what the platform's ExifInterface can carry from the source onto the new JPEG: date, camera, lens, exposure,
     * GPS, description, artist and copyright. The orientation is set to normal (the pixels are already turned) and the
     * size tags to the new size. Lost: XMP, the ICC profile, MakerNotes, the embedded thumbnail, and every tag not in
     * [EXIF_TAGS]. A source ExifInterface cannot read (no EXIF, or a format it does not know) gives a JPEG without any.
     */
    private fun copyExif(src: Uri, jpeg: File, w: Int, h: Int) {
        try {
            val from = cr.openInputStream(src)?.use { ExifInterface(it) } ?: return
            val to = ExifInterface(jpeg.absolutePath)
            for (t in EXIF_TAGS) from.getAttribute(t)?.let { to.setAttribute(t, it) }
            to.setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL.toString())
            to.setAttribute(ExifInterface.TAG_PIXEL_X_DIMENSION, w.toString())
            to.setAttribute(ExifInterface.TAG_PIXEL_Y_DIMENSION, h.toString())
            to.saveAttributes()
        } catch (_: Exception) { /* the picture is right without metadata */ }
    }

    // ---- shared

    /**
     * Puts the finished bytes in [temp] where they belong. [replace]: over the item itself. Else a sibling called [name]
     * (numbered when taken) in the granted folder, or, without a writable folder, the user is asked for a place and the
     * answer is `pending`. The row is read again and the answer names the written file.
     */
    private fun store(i: Int, temp: File, replace: Boolean, name: String, mime: String): Act {
        val item = library.row().items.getOrNull(i) ?: return Act.no(Router.MSG_UNREADABLE)
        val uri = item.ref as? Uri ?: return Act.no(Router.MSG_UNREADABLE)
        if (replace) {
            (cr.openOutputStream(uri, "wt") ?: return Act.no(Msg.FAILED)).use { o -> temp.inputStream().use { it.copyTo(o) } }
            return written(library.reread(item.name), item.name)
        }
        val folder = library.writableFolder()
        if (folder == null) {
            val taken = pending?.file
            pending = Pending(temp, name)
            if (taken != null && taken != temp) taken.delete()
            host.launchCreate(name, mime)
            return Act.ok("pending" to true)
        }
        val used = library.names() ?: emptySet()
        val free = numberedName(name) { it in used }
        val made = DocumentsContract.createDocument(cr, folder, mime, free) ?: return Act.no(Msg.FAILED)
        try {
            (cr.openOutputStream(made, "wt") ?: error("no stream")).use { o -> temp.inputStream().use { it.copyTo(o) } }
        } catch (e: Exception) { try { DocumentsContract.deleteDocument(cr, made) } catch (_: Exception) {}; throw e }
        val real = library.displayName(made) ?: free
        return written(library.reread(real), real)
    }

    private fun written(row: Row, name: String): Act {
        val at = row.items.indexOfFirst { it.name == name }
        val it = row.items.getOrNull(at) ?: return Act.ok("i" to 0)
        return Act.ok("i" to at, "name" to it.name, "size" to it.size, "mtime" to it.mtime)
    }

    private fun indexOf(row: Row, name: String) = row.items.indexOfFirst { it.name == name }.coerceAtLeast(0)
    private fun uriOf(i: Int): Uri? = library.row().items.getOrNull(i)?.ref as? Uri
    private fun mimeOf(name: String): String =
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(splitName(name).second.removePrefix(".").lowercase()) ?: "application/octet-stream"

    private companion object {
        val EXIF_TAGS = listOf(
            ExifInterface.TAG_DATETIME, ExifInterface.TAG_DATETIME_ORIGINAL, ExifInterface.TAG_DATETIME_DIGITIZED,
            ExifInterface.TAG_SUBSEC_TIME, ExifInterface.TAG_SUBSEC_TIME_ORIGINAL, ExifInterface.TAG_SUBSEC_TIME_DIGITIZED,
            ExifInterface.TAG_OFFSET_TIME, ExifInterface.TAG_OFFSET_TIME_ORIGINAL, ExifInterface.TAG_OFFSET_TIME_DIGITIZED,
            ExifInterface.TAG_MAKE, ExifInterface.TAG_MODEL, ExifInterface.TAG_SOFTWARE, ExifInterface.TAG_IMAGE_DESCRIPTION,
            ExifInterface.TAG_ARTIST, ExifInterface.TAG_COPYRIGHT, "LensMake", "LensModel",
            ExifInterface.TAG_EXPOSURE_TIME, ExifInterface.TAG_F_NUMBER, "PhotographicSensitivity",
            ExifInterface.TAG_FOCAL_LENGTH, ExifInterface.TAG_FOCAL_LENGTH_IN_35MM_FILM, ExifInterface.TAG_FLASH,
            ExifInterface.TAG_WHITE_BALANCE, ExifInterface.TAG_EXPOSURE_PROGRAM, ExifInterface.TAG_EXPOSURE_BIAS_VALUE,
            ExifInterface.TAG_EXPOSURE_MODE, ExifInterface.TAG_METERING_MODE, ExifInterface.TAG_APERTURE_VALUE,
            ExifInterface.TAG_GPS_LATITUDE, ExifInterface.TAG_GPS_LATITUDE_REF, ExifInterface.TAG_GPS_LONGITUDE,
            ExifInterface.TAG_GPS_LONGITUDE_REF, ExifInterface.TAG_GPS_ALTITUDE, ExifInterface.TAG_GPS_ALTITUDE_REF,
            ExifInterface.TAG_GPS_TIMESTAMP, ExifInterface.TAG_GPS_DATESTAMP,
        )
    }
}

/** `window.monetAndroid`: the write path of the page, since shouldInterceptRequest sees no request bodies. */
class MonetAndroid(private val editor: Editor) {
    @JavascriptInterface fun writeBegin(i: Int, size: Long, mtime: Long, copy: String): String = editor.begin(i, size, mtime, copy)
    @JavascriptInterface fun writeChunk(token: String, base64: String): Boolean = editor.chunk(token, base64)
    @JavascriptInterface fun writeCommit(token: String): String = editor.commit(token)
    @JavascriptInterface fun writeOpen(token: String): String = editor.open(token)
}
