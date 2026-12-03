package dev.kaleve.monet.viewer

import org.junit.Assert.*
import org.junit.Test
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

class EditTest {
    @Test fun splitsNames() {
        assertEquals("a" to ".jpg", splitName("a.jpg"))
        assertEquals("a.b" to ".c", splitName("a.b.c"))
        assertEquals(".bashrc" to "", splitName(".bashrc"))
        assertEquals("x." to "", splitName("x."))
        assertEquals("Makefile" to "", splitName("Makefile"))
    }

    @Test fun numbersCopies() {
        assertEquals("a Kopie.jpg", numberedName("a Kopie.jpg") { false })
        assertEquals("a Kopie 2.jpg", numberedName("a Kopie.jpg") { it == "a Kopie.jpg" })
        assertEquals("a Kopie 3.jpg", numberedName("a Kopie.jpg") { it in setOf("a Kopie.jpg", "a Kopie 2.jpg") })
    }

    @Test fun duplicateNames() {
        assertEquals("Bild Kopie.jpg", duplicateName("Bild.jpg") { false })
        assertEquals("Bild Kopie 2.jpg", duplicateName("Bild.jpg") { it == "Bild Kopie.jpg" })
        assertEquals("Notiz Kopie", duplicateName("Notiz") { false })
    }

    @Test fun namesAndConflicts() {
        assertTrue(validName("a b.txt"))
        assertFalse(validName("")); assertFalse(validName("a/b")); assertFalse(validName(".."))
        assertFalse(changedOnDisk(10, 5, 10, 5))
        assertTrue(changedOnDisk(10, 5, 11, 5)); assertTrue(changedOnDisk(10, 5, 10, 6))
    }

    @Test fun parsesImageSave() {
        val p = parseImageSave(mapOf("i" to "0"))!!
        assertEquals(ImageSave(0, Crop(0.0, 0.0, 1.0, 1.0), 0.0, 0, false), p)
        val q = parseImageSave(mapOf("rot" to "-90", "crop" to "0.1,0.2,0.5,0.9", "angle" to "50", "max" to "1600", "copy" to "1"))!!
        assertEquals(270, q.rot); assertEquals(45.0, q.angle, 0.0); assertEquals(1600, q.max); assertTrue(q.copy)
        assertEquals(0.8, q.crop.h, 1e-9)  // held inside the picture
        assertNull(parseImageSave(mapOf("rot" to "45")))
        assertNull(parseImageSave(mapOf("crop" to "0,0,1")))
        assertNull(parseImageSave(mapOf("crop" to "0,0,0,1")))
        assertNull(parseImageSave(mapOf("angle" to "x")))
    }

    @Test fun straightScaleFormula() {
        assertEquals(1.0, straightScale(300.0, 200.0, 0.0), 1e-12)
        assertEquals(1 / Math.sqrt(2.0), straightScale(100.0, 100.0, 45.0), 1e-12)
        // brute force: the scaled rectangle's corners lie inside the turned picture and the scale is the largest that does
        for ((w, h) in listOf(300.0 to 200.0, 200.0 to 300.0, 100.0 to 100.0, 4000.0 to 3000.0)) for (deg in listOf(-45.0, -10.0, 3.0, 20.0, 45.0)) {
            val s = straightScale(w, h, deg)
            val a = Math.toRadians(abs(deg))
            fun fits(k: Double): Boolean {
                val x = k * w / 2; val y = k * h / 2
                val ux = x * cos(a) + y * sin(a); val uy = x * sin(a) + y * cos(a)
                return ux <= w / 2 + 1e-9 && uy <= h / 2 + 1e-9
            }
            assertTrue("$w $h $deg", fits(s)); assertFalse("$w $h $deg", fits(s * 1.001))
        }
    }

    @Test fun plansImages() {
        val full = Crop(0.0, 0.0, 1.0, 1.0)
        assertEquals(ImagePlan(400, 200, 0f, 1f, 200f, 100f), planImage(400, 200, ImageSave(0, full, 0.0, 0, false)))
        val turned = planImage(400, 200, ImageSave(90, full, 0.0, 0, false))
        assertEquals(200, turned.outW); assertEquals(400, turned.outH); assertEquals(90f, turned.degrees, 0f)
        val small = planImage(4000, 2000, ImageSave(0, full, 0.0, 1000, false))
        assertEquals(1000, small.outW); assertEquals(500, small.outH); assertEquals(0.25f, small.scale, 1e-6f)
        val half = planImage(400, 200, ImageSave(0, Crop(0.5, 0.0, 0.5, 1.0), 0.0, 0, false))
        assertEquals(200, half.outW); assertEquals(200, half.outH); assertEquals(0f, half.tx, 0f)  // the crop's left edge is the centre
        val st = planImage(100, 100, ImageSave(0, full, 45.0, 0, false))
        assertEquals(71, st.outW); assertEquals(45f, st.degrees, 0f)
        assertEquals(1, planImage(10, 10, ImageSave(0, Crop(0.0, 0.0, 0.01, 0.01), 0.0, 0, false)).outW)
    }

    @Test fun targets() {
        assertEquals(Target(ImgFormat.JPEG, false, "a.JPG"), imageTarget("a.JPG", false))
        assertEquals(Target(ImgFormat.PNG, false, "a.png"), imageTarget("a.png", true))
        assertEquals(Target(ImgFormat.JPEG, true, "a.jpg"), imageTarget("a.heic", false))
        assertEquals(Target(ImgFormat.PNG, true, "a.png"), imageTarget("a.webp", true))
        assertEquals(Target(ImgFormat.JPEG, true, "IMG.jpg"), imageTarget("IMG.dng", false))
    }

    @Test fun routesEditActions() {
        val b = FakeBackend(Row(listOf(Item("a.jpg", 1, 1), Item("b.txt", 2, 2)), 0, "f", false))
        val r = Router(b)
        assertEquals("{\"ok\":true,\"i\":1}", r.handle("/act/rename", "i=1&name=n%C3%B6.txt").body.readBytes().toString(Charsets.UTF_8))
        assertFalse(r.act("rename", 1, mapOf("name" to "a/b")).ok)
        assertFalse(r.act("rename", 9, mapOf("name" to "x")).ok)
        r.act("duplicate", 0); r.act("trash", 1); r.act("close", -1, mapOf("force" to "1"))
        assertTrue(r.act("imagesave", 0, mapOf("rot" to "90", "copy" to "1")).ok)
        assertFalse(r.act("imagesave", 0, mapOf("rot" to "7")).ok)
        assertEquals(listOf("rename 1 nö.txt", "duplicate 0", "trash 1", "close true", "imagesave 0 90 true"), b.log)
    }

    @Test fun rowWritableFlag() {
        val row = folderRow(listOf(Child("a.jpg", 1, 1, false, null, true), Child("b.jpg", 1, 1, false)), "f", "a.jpg", 1)
        assertEquals("[true, false]", row.items.map { it.w }.toString())
        assertTrue(row.toJson().contains("\"name\":\"a.jpg\",\"size\":1,\"mtime\":1,\"w\":true"))
    }
}
