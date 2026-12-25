package dev.kaleve.monet.viewer

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.pdf.PdfRenderer
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.webkit.MimeTypeMap
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Longest side of a decoded picture, whatever the page asks for: 8192 px of ARGB is 256 MB. */
private const val MAX_SIDE = 4096

/**
 * Reads what the row's files hold: slices, decoded pictures, PDF pages. A provider that cannot seek (a pipe) is copied to
 * the cache once, the first time anything needs to seek in it.
 */
class FileAccess(private val ctx: Context) {
    private val cr = ctx.contentResolver
    private val dir = File(ctx.cacheDir, "viewer")
    private val copies = HashMap<Uri, File>()
    private val pdfs = HashMap<Uri, PdfDoc?>()

    init { dir.deleteRecursively(); dir.mkdirs() }

    private class PdfDoc(val pfd: ParcelFileDescriptor, val renderer: PdfRenderer, val sizes: List<Pair<Int, Int>>)

    private fun openFd(uri: Uri): ParcelFileDescriptor? = try { cr.openFileDescriptor(uri, "r") } catch (_: Exception) { null }

    private fun seekable(pfd: ParcelFileDescriptor): Boolean =
        try { Os.lseek(pfd.fileDescriptor, 0, OsConstants.SEEK_CUR); true } catch (_: ErrnoException) { false }

    /** A descriptor that can seek: the file itself, or its copy in the cache. The caller closes it. */
    @Synchronized
    fun seekableFd(uri: Uri): ParcelFileDescriptor? {
        copies[uri]?.let { return ParcelFileDescriptor.open(it, ParcelFileDescriptor.MODE_READ_ONLY) }
        val pfd = openFd(uri) ?: return null
        if (seekable(pfd)) return pfd
        pfd.close()
        val copy = File(dir, "c${copies.size}")
        try {
            (cr.openInputStream(uri) ?: return null).use { i -> copy.outputStream().use { o -> i.copyTo(o) } }
        } catch (_: IOException) { copy.delete(); return null }
        copies[uri] = copy
        return ParcelFileDescriptor.open(copy, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    /** Bytes from [start], [length] of them (to the end when below 0). Closing the stream closes the descriptor. */
    fun open(uri: Uri, start: Long, length: Long): InputStream? {
        val pfd = seekableFd(uri) ?: return null
        return try {
            val fin = FileInputStream(pfd.fileDescriptor)
            if (start > 0) fin.channel.position(start)
            Bounded(fin, if (length < 0) Long.MAX_VALUE else length, pfd)
        } catch (e: IOException) { pfd.close(); null }
    }

    private class Bounded(inner: InputStream, private var left: Long, private val pfd: ParcelFileDescriptor) : FilterInputStream(inner) {
        override fun read(): Int {
            if (left <= 0) return -1
            val b = super.read(); if (b >= 0) left--; return b
        }
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (left <= 0) return -1
            val n = super.read(b, off, min(len.toLong(), left).toInt()); if (n > 0) left -= n; return n
        }
        override fun skip(n: Long): Long { val s = super.skip(min(n, left)); left -= s; return s }
        override fun available(): Int = min(super.available().toLong(), left).toInt()
        override fun close() { try { super.close() } finally { pfd.close() } }
    }

    // ---- pictures

    /** The picture decoded by the system, longest side at most [w], orientation applied: JPEG, or PNG when it has alpha. */
    fun image(uri: Uri, w: Int): Encoded? = try {
        val side = w.coerceIn(1, MAX_SIDE)
        val src = copies[uri]?.let { ImageDecoder.createSource(it) } ?: ImageDecoder.createSource(cr, uri)
        val bmp = ImageDecoder.decodeBitmap(src) { dec, info, _ ->
            val longest = max(info.size.width, info.size.height)
            val k = if (longest > side) side.toDouble() / longest else 1.0
            dec.setTargetSize(max(1, (info.size.width * k).roundToInt()), max(1, (info.size.height * k).roundToInt()))
            dec.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }
        encode(bmp)
    } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }

    private fun encode(bmp: Bitmap): Encoded {
        val out = ByteArrayOutputStream()
        val alpha = bmp.hasAlpha()
        bmp.compress(if (alpha) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG, 85, out)
        bmp.recycle()
        return Encoded(if (alpha) "image/png" else "image/jpeg", out.toByteArray())
    }

    /** A picture at thumbnail size, the first page of a PDF or a frame of a video; null for every other file. */
    fun thumb(uri: Uri, name: String, w: Int): Encoded? {
        if (name.substringAfterLast('.', "").equals("pdf", true)) return pdfPage(uri, 0, w)?.let { Encoded("image/jpeg", it) }
        if (mimeOf(uri, name).startsWith("video/")) return frame(uri, w)
        return image(uri, w)
    }

    private fun frame(uri: Uri, w: Int): Encoded? = try {
        val side = w.coerceIn(1, MAX_SIDE)
        MediaMetadataRetriever().use { r ->
            r.setDataSource(ctx, uri)
            r.getScaledFrameAtTime(-1, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, side, side)?.let { encode(it) }
        }
    } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }

    // ---- PDF: one renderer per file, and PdfRenderer is single-threaded, so every use of it holds the document's lock

    private fun pdf(uri: Uri): PdfDoc? = synchronized(pdfs) {
        if (pdfs.containsKey(uri)) return pdfs[uri]
        val doc = try {
            val pfd = seekableFd(uri)
            if (pfd == null) null else try {
                val r = PdfRenderer(pfd)
                PdfDoc(pfd, r, List(r.pageCount) { p -> r.openPage(p).use { it.width to it.height } })
            } catch (_: Exception) { pfd.close(); null }
        } catch (_: Exception) { null }
        pdfs[uri] = doc
        doc
    }

    fun pdfPages(uri: Uri): List<Pair<Int, Int>>? = pdf(uri)?.sizes

    /** Page [p] (0-based) [w] pixels wide on white, as JPEG 90: a PNG of a full-screen page takes far longer to encode. */
    fun pdfPage(uri: Uri, p: Int, w: Int): ByteArray? {
        val doc = pdf(uri) ?: return null
        if (p !in doc.sizes.indices) return null
        val (pw, ph) = doc.sizes[p]
        if (pw <= 0 || ph <= 0) return null
        val width = w.coerceIn(1, MAX_SIDE)
        val height = (width.toDouble() * ph / pw).roundToInt().coerceIn(1, MAX_SIDE * 2)
        return try {
            val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            bmp.eraseColor(Color.WHITE)
            synchronized(doc) { doc.renderer.openPage(p).use { it.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY) } }
            val out = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, 90, out)
            bmp.recycle()
            out.toByteArray()
        } catch (_: Exception) { null } catch (_: OutOfMemoryError) { null }
    }

    fun mimeOf(uri: Uri, name: String): String =
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())
            ?: cr.getType(uri)?.takeIf { it != "application/octet-stream" } ?: "*/*"

    fun close() {
        synchronized(pdfs) { for (d in pdfs.values) if (d != null) synchronized(d) { try { d.renderer.close(); d.pfd.close() } catch (_: Exception) {} }; pdfs.clear() }
        dir.deleteRecursively()
    }
}
