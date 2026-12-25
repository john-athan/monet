package dev.kaleve.monet.viewer

import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.InputStream

class FakeBackend(var row: Row, val data: Map<Int, ByteArray> = emptyMap()) : Backend {
    val log = ArrayList<String>()
    override fun page(): InputStream? = ByteArrayInputStream("<html>".toByteArray())
    override fun row() = row
    override fun open(i: Int, start: Long, length: Long): InputStream? {
        log += "open $i $start $length"
        val d = data[i] ?: return null
        val end = if (length < 0) d.size else minOf(d.size.toLong(), start + length).toInt()
        return ByteArrayInputStream(d, start.toInt(), end - start.toInt())
    }
    override fun mime(i: Int) = "video/mp4"
    override fun image(i: Int, w: Int) = if (i == 0) Encoded("image/jpeg", byteArrayOf(1, 2)).also { log += "image $i $w" } else null
    override fun thumb(i: Int, w: Int) = if (i == 0) Encoded("image/png", byteArrayOf(3)).also { log += "thumb $i $w" } else null
    override fun pdfPages(i: Int) = if (i == 1) listOf(595 to 842, 842 to 595) else null
    override fun pdfPage(i: Int, p: Int, w: Int) = if (i == 1 && p < 2) byteArrayOf(9).also { log += "page $i $p $w" } else null
    override val actions = object : Actions {
        override fun close(force: Boolean) = Act.ok().also { log += "close $force" }
        override fun rename(i: Int, name: String) = Act.ok("i" to i).also { log += "rename $i $name" }
        override fun duplicate(i: Int) = Act.ok("i" to i + 1).also { log += "duplicate $i" }
        override fun trash(i: Int) = Act.ok("i" to i).also { log += "trash $i" }
        override fun imageSave(i: Int, p: ImageSave) = Act.ok("i" to i).also { log += "imagesave $i ${p.rot} ${p.copy}" }
        override fun upload(i: Int) = Act.ok("url" to "https://x/foto/$i").also { log += "upload $i" }
        override fun edit(i: Int) = Act.ok().also { log += "edit $i" }
        override fun widen() = Act.ok("pending" to true).also { log += "widen" }
    }
}

class RouterTest {
    private val row = Row(listOf(Item("a.jpg", 10, 111), Item("b \"x\".pdf", 20, 222), Item("c.txt", 100, 0)), 1, null, true)
    private val data = mapOf(2 to ByteArray(100) { it.toByte() })
    private val b = FakeBackend(row, data)
    private val r = Router(b)
    private fun text(x: Reply) = String(x.body.readBytes(), Charsets.UTF_8)

    @Test fun parsesPathsAndQueries() {
        assertEquals(Req.Page, parseRequest("/viewer.html", "style=monet&platform=android"))
        assertEquals(Req.RowReq, parseRequest("/row", null))
        assertEquals(Req.File(3, null, null), parseRequest("/f/3", null))
        assertEquals(Req.File(3, 5, 7), parseRequest("/f/3", "o=5&l=7"))
        assertEquals(Req.Image(0, 800), parseRequest("/f/0/image", "w=800"))
        assertEquals(Req.Image(0, DEFAULT_IMAGE_W), parseRequest("/f/0/image", null))
        assertEquals(Req.Image(0, MAX_W), parseRequest("/f/0/image", "w=99999"))
        assertEquals(Req.Image(0, 1), parseRequest("/f/0/image", "w=0"))
        assertEquals(Req.Thumb(2, 256), parseRequest("/f/2/thumb", "w=256"))
        assertEquals(Req.PdfInfo(1), parseRequest("/f/1/pdf", null))
        assertEquals(Req.PdfPage(1, 4, 900), parseRequest("/f/1/pdf/4", "w=900"))
        assertEquals(Req.ActReq("upload", 2, mapOf("i" to "2")), parseRequest("/act/upload", "i=2"))
        assertEquals(Req.ActReq("close", -1, emptyMap()), parseRequest("/act/close", null))
    }

    @Test fun aPlayerGetsRanges() {
        assertEquals(Span(0, 100), rangeOf("bytes=0-", 100))
        assertEquals(Span(10, 11), rangeOf("bytes=10-20", 100))
        assertEquals(Span(90, 10), rangeOf("bytes=90-500", 100))
        assertEquals(Span(95, 5), rangeOf("bytes=-5", 100))
        for (h in listOf(null, "", "bytes=", "bytes=-", "bytes=100-", "bytes=20-10", "bytes=0-1,5-6", "items=0-1")) assertNull(h, rangeOf(h, 100))
        val part = r.handle("/f/2/media", null, "bytes=10-19")
        assertEquals(206, part.status); assertEquals("video/mp4", part.mime)
        assertEquals("bytes 10-19/100", part.headers["Content-Range"])
        assertEquals("10", part.headers["Content-Length"])
        assertEquals("WebView skips to the start itself", 100, part.body.readBytes().size)
        val whole = r.handle("/f/2/media", null)
        assertEquals(200, whole.status); assertEquals(100, whole.body.readBytes().size)
        assertEquals(404, r.handle("/f/9/media", null, "bytes=0-").status)
    }

    @Test fun badPathsAreNotFound() {
        for (p in listOf("/", "/nope", "/f", "/f/", "/f/x", "/f/-1", "/f/1/other", "/f/1/pdf/x", "/f/1/pdf/-1", "/act", "/act/", "/f/1/image/2", "/f/+1", "/row/x"))
            assertEquals(p, Req.NotFound, parseRequest(p, null))
    }

    @Test fun queryDecoding() {
        assertEquals(mapOf("a" to "b c", "d" to "é", "e" to ""), parseQuery("a=b%20c&d=%C3%A9&e"))
        assertEquals(mapOf("a" to "1"), parseQuery("a=1&a=2&bad=%zz"))
        assertTrue(parseQuery(null).isEmpty())
    }

    @Test fun sliceMath() {
        assertEquals(Span(0, 100), sliceOf(100, null, null))
        assertEquals(Span(10, 20), sliceOf(100, 10, 20))
        assertEquals(Span(90, 10), sliceOf(100, 90, 50))        // cut at the end
        assertEquals(Span(100, 0), sliceOf(100, 150, 10))       // past the end
        assertEquals(Span(100, 0), sliceOf(100, 100, 10))
        assertEquals(Span(0, 0), sliceOf(100, 0, 0))
        assertEquals(Span(0, 100), sliceOf(100, -5, 1000))      // negative offset: from the start
        val gib = 1L shl 30
        assertEquals(Span(5, SLICE_CAP), sliceOf(gib, 5, gib))   // capped at 16 MiB
        assertEquals(Span(5, SLICE_CAP), sliceOf(gib, 5, null))  // no length: the cap
        assertEquals(Span(0, 0), sliceOf(100, 0, -1))
        assertEquals(Span(7, SLICE_CAP), sliceOf(-1, 7, null))   // unknown size
        assertEquals(Span(0, -1), sliceOf(-1, null, null))
    }

    @Test fun fileRoute() {
        assertEquals(100, r.handle("/f/2", null).body.readBytes().size)
        val s = r.handle("/f/2", "o=95&l=50")
        assertEquals(200, s.status); assertEquals("application/octet-stream", s.mime)
        assertArrayEquals(ByteArray(5) { (95 + it).toByte() }, s.body.readBytes())
        assertEquals("open 2 0 100", b.log[0]); assertEquals("open 2 95 5", b.log[1])
        assertEquals(0, r.handle("/f/2", "o=500&l=5").body.readBytes().size)
        assertEquals(404, r.handle("/f/3", null).status)  // not in the row
        assertEquals(404, r.handle("/f/0", null).status)  // the provider has nothing
    }

    @Test fun imageAndThumbRoutes() {
        val i = r.handle("/f/0/image", "w=640")
        assertEquals("image/jpeg", i.mime); assertEquals(200, i.status)
        assertEquals(404, r.handle("/f/1/image", "w=640").status)
        assertEquals("image/png", r.handle("/f/0/thumb", "w=96").mime)
        assertEquals(404, r.handle("/f/2/thumb", "w=96").status)
        assertEquals(listOf("image 0 640", "thumb 0 96"), b.log)
    }

    @Test fun pdfShapes() {
        val j = r.handle("/f/1/pdf", null)
        assertEquals("application/json", j.mime); assertEquals("{\"pages\":[[595,842],[842,595]]}", text(j))
        assertEquals(404, r.handle("/f/0/pdf", null).status)
        val p = r.handle("/f/1/pdf/1", "w=500")
        assertEquals("image/jpeg", p.mime); assertEquals("page 1 1 500", b.log.last())
        assertEquals(404, r.handle("/f/1/pdf/2", "w=500").status)
        assertEquals("{\"pages\":[]}", pdfJson(emptyList()))
    }

    @Test fun rowShape() {
        assertEquals(
            "{\"items\":[{\"i\":0,\"name\":\"a.jpg\",\"size\":10,\"mtime\":111,\"w\":false},{\"i\":1,\"name\":\"b \\\"x\\\".pdf\",\"size\":20,\"mtime\":222,\"w\":false}," +
                "{\"i\":2,\"name\":\"c.txt\",\"size\":100,\"mtime\":0,\"w\":false}],\"start\":1,\"folder\":null,\"canWiden\":true}",
            text(r.handle("/row", null)))
        assertEquals("{\"items\":[],\"start\":0,\"folder\":\"Bilder\",\"canWiden\":false}", Row(emptyList(), 0, "Bilder", false).toJson())
        assertEquals("\"\\u0001\\u2028ä\"", jsonString("\u0001 ä"))
    }

    @Test fun pageRoute() {
        val p = r.handle("/viewer.html", "style=ernst")
        assertEquals("text/html", p.mime); assertEquals("<html>", text(p))
    }

    @Test fun actRouting() {
        assertEquals("{\"ok\":true}", text(r.handle("/act/ready", "i=0")))
        assertEquals("{\"ok\":true}", text(r.handle("/act/close", null)))
        assertEquals("{\"ok\":true,\"pending\":true}", text(r.handle("/act/widen", "i=0")))
        assertEquals("{\"ok\":true,\"url\":\"https://x/foto/1\"}", text(r.handle("/act/upload", "i=1")))
        assertEquals("{\"ok\":true}", text(r.handle("/act/edit", "i=2")))
        assertEquals("{\"ok\":false}", text(r.handle("/act/preview", "i=0&top=1&bottom=2")))
        assertEquals("{\"ok\":false}", text(r.handle("/act/reveal", "i=0")))
        assertEquals("{\"ok\":false}", text(r.handle("/act/unknown", null)))
        assertEquals("{\"ok\":false,\"message\":\"Diese Datei lässt sich nicht lesen.\"}", text(r.handle("/act/upload", "i=9")))
        assertEquals("{\"ok\":false,\"message\":\"Diese Datei lässt sich nicht lesen.\"}", text(r.handle("/act/edit", null)))
        assertEquals(listOf("close false", "widen", "upload 1", "edit 2"), b.log)
        assertEquals("{\"ok\":false,\"message\":\"Dieses Gerät ist nicht mit Monet verbunden.\"}", Act.no("Dieses Gerät ist nicht mit Monet verbunden.").toJson())
    }
}
