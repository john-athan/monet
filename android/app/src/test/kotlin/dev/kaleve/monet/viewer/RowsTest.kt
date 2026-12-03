package dev.kaleve.monet.viewer

import org.junit.Assert.*
import org.junit.Test

class RowsTest {
    private fun sorted(vararg n: String) = n.sortedWith(naturalOrder)

    @Test fun naturalNumbers() {
        assertEquals(listOf("Bild 1", "Bild 2", "Bild 10", "Bild 100"), sorted("Bild 10", "Bild 100", "Bild 2", "Bild 1"))
        assertEquals(listOf("a2", "a02b", "a10"), sorted("a10", "a02b", "a2"))
        assertTrue(naturalCompare("Bild 2", "Bild 10") < 0)
        assertTrue(naturalCompare("IMG_0099.jpg", "IMG_0100.jpg") < 0)
        assertTrue(naturalCompare("99999999999999999999999", "100000000000000000000000") < 0)  // no overflow
    }

    @Test fun naturalCase() {
        assertEquals(listOf("a.txt", "B.txt", "c.txt"), sorted("c.txt", "B.txt", "a.txt"))
        assertEquals(0, naturalCompare("x", "x"))
        assertTrue(naturalCompare("a", "ab") < 0)
        assertTrue(naturalCompare("", "a") < 0)
        assertNotEquals(0, naturalCompare("A", "a"))  // distinct names never tie, the order stays stable
    }

    private val kids = listOf(
        Child("Bild 10.jpg", 5, 3, false), Child("Bild 2.jpg", 7, 2, false), Child(".hidden", 1, 1, false),
        Child("sub", 0, 0, true), Child("b.pdf", 9, 4, false), Child("Bild 2.jpg", 8, 5, false),
    )

    @Test fun folderRowFromFakeList() {
        val r = folderRow(kids, "Urlaub", "Bild 10.jpg", 5)
        assertEquals(listOf("b.pdf", "Bild 2.jpg", "Bild 2.jpg", "Bild 10.jpg"), r.items.map { it.name })
        assertEquals("Urlaub", r.folder); assertFalse(r.canWiden)
        assertEquals(3, r.start)
        assertEquals(5L, r.items[3].size)
    }

    @Test fun openedFileFoundByNameAndSize() {
        assertEquals(1, folderRow(kids, "f", "Bild 2.jpg", 7).start)
        assertEquals(2, folderRow(kids, "f", "Bild 2.jpg", 8).start)
        assertEquals(1, folderRow(kids, "f", "Bild 2.jpg", 999).start)  // size changed: the name alone
        assertEquals(0, folderRow(kids, "f", "gone.jpg", 1).start)
    }

    @Test fun hiddenSkippedUnlessOpened() {
        assertFalse(folderRow(kids, "f", "b.pdf", 9).items.any { it.name.startsWith(".") })
        val r = folderRow(kids, "f", ".hidden", 1)
        assertEquals(".hidden", r.items[r.start].name)
    }

    @Test fun refsSurvive() {
        val r = folderRow(listOf(Child("a", 1, 1, false, "uri-a")), "f", "a", 1)
        assertEquals("uri-a", r.items[0].ref)
    }

    @Test fun docIds() {
        assertEquals("primary:Download/x.jpg", DocIds.ofPath("/storage/emulated/0/Download/x.jpg"))
        assertEquals("primary:x.jpg", DocIds.ofPath("/sdcard/x.jpg"))
        assertNull(DocIds.ofPath("/data/x")); assertNull(DocIds.ofPath(null))
        assertEquals("primary:Download", DocIds.parent("primary:Download/x.jpg"))
        assertEquals("primary:", DocIds.parent("primary:x.jpg"))
        assertNull(DocIds.parent("primary:")); assertNull(DocIds.parent("x"))
        assertTrue(DocIds.inside("primary:Download", "primary:Download/a/b.jpg"))
        assertFalse(DocIds.inside("primary:Download", "primary:Downloads/b.jpg"))
        assertFalse(DocIds.inside("primary:Download", "primary:Download"))
        assertTrue(DocIds.inside("primary:", "primary:x.jpg"))
        assertTrue(DocIds.covers("primary:Download", "primary:Download"))
        assertEquals("primary:Download/a", DocIds.folderFor("primary:Download", "primary:Download/a/b.jpg"))
        assertEquals("primary:Pictures", DocIds.folderFor("primary:Pictures", "primary:Download/b.jpg"))
        assertEquals("primary:Pictures", DocIds.folderFor("primary:Pictures", null))
        assertEquals("Download", DocIds.nameOf("primary:Download")); assertEquals("a", DocIds.nameOf("primary:Download/a"))
    }

}
