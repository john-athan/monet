package dev.kaleve.monet.viewer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SelectionTest {
    @get:Rule val tmp = TemporaryFolder()

    @Test fun aSelectionBecomesAFileOfItsOwn() {
        val a = Selection.write("<p>Grüße</p>\r\nx", tmp.root)!!
        val b = Selection.write("zwei", tmp.root)!!
        assertEquals("Auswahl.txt", a.name)
        assertEquals("<p>Grüße</p>\nx", a.readText())
        assertFalse(a.parentFile == b.parentFile)
    }

    @Test fun blanksAreNoSelection() { assertNull(Selection.write(" \n", tmp.root)); assertNull(Selection.write(null, tmp.root)) }

    @Test fun yesterdaysIsGone() {
        val a = Selection.write("alt", tmp.root)!!
        Selection.write("neu", tmp.root, System.currentTimeMillis() + 90_000_000)
        assertFalse(a.exists())
    }
}
