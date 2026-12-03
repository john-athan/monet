package dev.kaleve.monet.viewer

import java.io.ByteArrayInputStream
import java.io.InputStream
import java.net.URLDecoder

// The bridge protocol of app/docs/viewer.md as plain Kotlin: no android.* types, so the JVM tests cover every route.
// ViewerActivity's WebViewClient only turns a WebResourceRequest into (path, query) and a Reply into a WebResourceResponse.

const val VIEWER_HOST = "monet.viewer"
const val SLICE_CAP = 16L * 1024 * 1024

/** One file of the row. [ref] is whatever the platform needs to open it (a Uri); it never reaches the page. */
data class Item(val name: String, val size: Long, val mtime: Long, val ref: Any? = null, val w: Boolean = false)

/** The files to move through. [start] is shown first, [folder] is the folder's name for a folder row. */
data class Row(val items: List<Item>, val start: Int, val folder: String?, val canWiden: Boolean)

/** Bytes plus the MIME type they are served as. */
class Encoded(val mime: String, val bytes: ByteArray)

/** What a route answers. [body] is a stream so a large file is never held in memory. */
class Reply(val status: Int, val mime: String, val body: InputStream) {
    companion object {
        fun json(text: String, status: Int = 200) = Reply(status, "application/json", ByteArrayInputStream(text.toByteArray(Charsets.UTF_8)))
        fun bytes(mime: String, data: ByteArray) = Reply(200, mime, ByteArrayInputStream(data))
        fun notFound() = Reply(404, "text/plain", ByteArrayInputStream(ByteArray(0)))
    }
}

/** The answer of an action: `{"ok":true,...}` or `{"ok":false,"message":"..."}`. */
data class Act(val ok: Boolean, val message: String? = null, val fields: List<Pair<String, Any?>> = emptyList()) {
    fun toJson(): String = buildString {
        append("{\"ok\":").append(ok)
        if (message != null) append(",\"message\":").append(jsonString(message))
        for ((k, v) in fields) append(',').append(jsonString(k)).append(':').append(jsonValue(v))
        append('}')
    }
    companion object {
        fun ok(vararg fields: Pair<String, Any?>) = Act(true, null, fields.toList())
        fun no(message: String) = Act(false, message)
        /** `{"ok":false}` with nothing to say (preview and reveal do not exist on Android). */
        val unsupported = Act(false)
    }
}

/** What the activity does for the actions that need a platform. All may block (upload does). */
interface Actions {
    /** [force]: finish now; else ask the page (`monetViewer.closing()`) first. */
    fun close(force: Boolean): Act
    fun rename(i: Int, name: String): Act
    fun duplicate(i: Int): Act
    fun trash(i: Int): Act
    fun imageSave(i: Int, p: ImageSave): Act
    fun upload(i: Int): Act
    fun edit(i: Int): Act
    fun widen(): Act
}

/** What the platform serves. Indices are positions in [row]. */
interface Backend {
    fun page(): InputStream?
    fun row(): Row
    /** [length] below 0: to the end. */
    fun open(i: Int, start: Long, length: Long): InputStream?
    fun image(i: Int, w: Int): Encoded?
    fun thumb(i: Int, w: Int): Encoded?
    /** Page sizes in PDF points, null when the file is not a PDF. */
    fun pdfPages(i: Int): List<Pair<Int, Int>>?
    fun pdfPage(i: Int, p: Int, w: Int): ByteArray?
    val actions: Actions
}

sealed interface Req {
    data object Page : Req
    data object RowReq : Req
    data class File(val i: Int, val offset: Long?, val length: Long?) : Req
    data class Image(val i: Int, val w: Int) : Req
    data class Thumb(val i: Int, val w: Int) : Req
    data class PdfInfo(val i: Int) : Req
    data class PdfPage(val i: Int, val p: Int, val w: Int) : Req
    data class ActReq(val name: String, val i: Int, val args: Map<String, String> = emptyMap()) : Req
    data object NotFound : Req
}

/** Longest side asked for when `w` is missing, and the bounds `w` is held to. */
const val DEFAULT_IMAGE_W = 2048
const val DEFAULT_THUMB_W = 256
const val DEFAULT_PAGE_W = 1000
const val MAX_W = 8192

fun parseQuery(query: String?): Map<String, String> {
    if (query.isNullOrEmpty()) return emptyMap()
    val out = LinkedHashMap<String, String>()
    for (part in query.split('&')) {
        if (part.isEmpty()) continue
        val eq = part.indexOf('=')
        val k = if (eq < 0) part else part.substring(0, eq)
        val v = if (eq < 0) "" else part.substring(eq + 1)
        val dk = decode(k) ?: continue
        val dv = decode(v) ?: continue
        out.putIfAbsent(dk, dv)
    }
    return out
}

private fun decode(s: String): String? = try { URLDecoder.decode(s, "UTF-8") } catch (_: IllegalArgumentException) { null }

private fun index(s: String): Int? = s.toIntOrNull()?.takeIf { it >= 0 && s.all { c -> c in '0'..'9' } }

private fun width(q: Map<String, String>, default: Int): Int {
    val raw = q["w"] ?: return default
    return (raw.toIntOrNull() ?: return default).coerceIn(1, MAX_W)
}

/** [path] is the URL path (`/f/3/image`), [query] the raw query without the `?`. */
fun parseRequest(path: String, query: String?): Req {
    val q = parseQuery(query)
    val seg = path.split('/').let { if (it.isNotEmpty() && it[0].isEmpty()) it.drop(1) else it }
    return when {
        seg == listOf("viewer.html") -> Req.Page
        seg == listOf("row") -> Req.RowReq
        seg.size == 2 && seg[0] == "f" -> index(seg[1])?.let { Req.File(it, q["o"]?.toLongOrNull(), q["l"]?.toLongOrNull()) } ?: Req.NotFound
        seg.size == 3 && seg[0] == "f" && seg[2] == "image" -> index(seg[1])?.let { Req.Image(it, width(q, DEFAULT_IMAGE_W)) } ?: Req.NotFound
        seg.size == 3 && seg[0] == "f" && seg[2] == "thumb" -> index(seg[1])?.let { Req.Thumb(it, width(q, DEFAULT_THUMB_W)) } ?: Req.NotFound
        seg.size == 3 && seg[0] == "f" && seg[2] == "pdf" -> index(seg[1])?.let { Req.PdfInfo(it) } ?: Req.NotFound
        seg.size == 4 && seg[0] == "f" && seg[2] == "pdf" -> {
            val i = index(seg[1]); val p = index(seg[3])
            if (i == null || p == null) Req.NotFound else Req.PdfPage(i, p, width(q, DEFAULT_PAGE_W))
        }
        seg.size == 2 && seg[0] == "act" && seg[1].isNotEmpty() -> Req.ActReq(seg[1], q["i"]?.toIntOrNull() ?: -1, q)
        else -> Req.NotFound
    }
}

/** Where a request for [offset]/[length] lands in a file of [size] bytes. */
data class Span(val start: Long, val length: Long)

/**
 * `?o=&l=` of `/f/<i>`: the length is capped at 16 MiB (and is the cap when missing), cut at the end of the file, and an
 * offset past the end is an empty slice at the end. Neither given: the whole file, no cap. [size] below 0 is unknown.
 */
fun sliceOf(size: Long, offset: Long?, length: Long?, cap: Long = SLICE_CAP): Span {
    if (offset == null && length == null) return Span(0, if (size < 0) -1 else size)
    val end = if (size < 0) Long.MAX_VALUE else size
    val o = (offset ?: 0).coerceIn(0, end)
    val l = (length ?: cap).coerceIn(0, cap)
    return Span(o, minOf(l, end - o))
}

class Router(private val b: Backend) {
    fun handle(path: String, query: String?): Reply = handle(parseRequest(path, query))

    fun handle(req: Req): Reply = when (req) {
        Req.NotFound -> Reply.notFound()
        Req.Page -> b.page()?.let { Reply(200, "text/html", it) } ?: Reply.notFound()
        Req.RowReq -> Reply.json(b.row().toJson())
        is Req.File -> withItem(req.i) { item ->
            val span = sliceOf(item.size, req.offset, req.length)
            if (span.length == 0L) Reply(200, OCTET, ByteArrayInputStream(ByteArray(0)))
            else b.open(req.i, span.start, span.length)?.let { Reply(200, OCTET, it) } ?: Reply.notFound()
        }
        is Req.Image -> withItem(req.i) { b.image(req.i, req.w)?.let { Reply.bytes(it.mime, it.bytes) } ?: Reply.notFound() }
        is Req.Thumb -> withItem(req.i) { b.thumb(req.i, req.w)?.let { Reply.bytes(it.mime, it.bytes) } ?: Reply.notFound() }
        is Req.PdfInfo -> withItem(req.i) { b.pdfPages(req.i)?.let { Reply.json(pdfJson(it)) } ?: Reply.notFound() }
        is Req.PdfPage -> withItem(req.i) { b.pdfPage(req.i, req.p, req.w)?.let { Reply.bytes("image/jpeg", it) } ?: Reply.notFound() }
        is Req.ActReq -> Reply.json(act(req.name, req.i, req.args).toJson())
    }

    private inline fun withItem(i: Int, f: (Item) -> Reply): Reply {
        val items = b.row().items
        return if (i in items.indices) f(items[i]) else Reply.notFound()
    }

    fun act(name: String, i: Int, args: Map<String, String> = emptyMap()): Act = when (name) {
        "ready" -> Act.ok()
        "close" -> b.actions.close(args["force"] == "1")
        "rename" -> withIndex(i) { b.actions.rename(i, (args["name"] ?: "").trim().takeIf { validName(it) } ?: return@withIndex Act.no(Msg.BAD_NAME)) }
        "duplicate" -> withIndex(i) { b.actions.duplicate(i) }
        "trash" -> withIndex(i) { b.actions.trash(i) }
        "imagesave" -> withIndex(i) { parseImageSave(args)?.let { b.actions.imageSave(i, it) } ?: Act.no(Msg.BAD_IMAGE) }
        "widen" -> b.actions.widen()
        "upload" -> if (b.row().items.indices.contains(i)) b.actions.upload(i) else Act.no(MSG_UNREADABLE)
        "edit" -> if (b.row().items.indices.contains(i)) b.actions.edit(i) else Act.no(MSG_UNREADABLE)
        "preview", "reveal" -> Act.unsupported
        else -> Act.unsupported
    }

    private inline fun withIndex(i: Int, f: () -> Act): Act = if (i in b.row().items.indices) f() else Act.no(MSG_UNREADABLE)

    companion object {
        const val OCTET = "application/octet-stream"
        const val MSG_UNREADABLE = "Diese Datei lässt sich nicht lesen."
    }
}

// JSON by hand: org.json is a stub in JVM tests, and the shapes are small and fixed by the protocol.

fun jsonString(s: String): String = buildString {
    append('"')
    for (c in s) when {
        c == '"' -> append("\\\"")
        c == '\\' -> append("\\\\")
        c == '\n' -> append("\\n")
        c == '\r' -> append("\\r")
        c == '\t' -> append("\\t")
        c < ' ' || c == ' ' || c == ' ' -> append("\\u%04x".format(c.code))
        else -> append(c)
    }
    append('"')
}

private fun jsonValue(v: Any?): String = when (v) {
    null -> "null"
    is String -> jsonString(v)
    is Boolean, is Int, is Long -> v.toString()
    else -> jsonString(v.toString())
}

fun Row.toJson(): String = buildString {
    append("{\"items\":[")
    items.forEachIndexed { i, it ->
        if (i > 0) append(',')
        append("{\"i\":").append(i).append(",\"name\":").append(jsonString(it.name))
            .append(",\"size\":").append(it.size).append(",\"mtime\":").append(it.mtime).append(",\"w\":").append(it.w).append('}')
    }
    append("],\"start\":").append(start).append(",\"folder\":").append(folder?.let { jsonString(it) } ?: "null")
        .append(",\"canWiden\":").append(canWiden).append('}')
}

fun pdfJson(pages: List<Pair<Int, Int>>): String = pages.joinToString(",", "{\"pages\":[", "]}") { "[${it.first},${it.second}]" }
