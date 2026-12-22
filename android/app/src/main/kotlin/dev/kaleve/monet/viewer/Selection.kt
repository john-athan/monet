package dev.kaleve.monet.viewer

import java.io.File
import java.util.UUID

/**
 * Text selected in another app ("In Monet anzeigen" in its selection toolbar) or shared as text (app/docs/viewer.md,
 * "Auswahl"). It becomes a file in the cache, since a file is what the viewer shows; the page works out what it is.
 */
object Selection {
    const val NAME = "Auswahl.txt"
    private const val DAY = 86_400_000L

    /** Null for nothing but blanks. What is older than a day is thrown away on the way. */
    fun write(text: CharSequence?, cache: File, now: Long = System.currentTimeMillis()): File? {
        if (text.isNullOrBlank()) return null
        val root = File(cache, "auswahl")
        root.listFiles()?.filter { now - it.lastModified() > DAY }?.forEach { it.deleteRecursively() }
        val dir = File(root, UUID.randomUUID().toString())
        if (!dir.mkdirs()) return null
        return File(dir, NAME).also { it.writeText(text.toString().replace("\r\n", "\n").replace('\r', '\n')) }
    }
}
