package dev.kaleve.monet.viewer

// How a row is made, apart from where the bytes come from: pure, so the tests can feed it a fake folder.

/** One entry of a folder listing. */
data class Child(val name: String, val size: Long, val mtime: Long, val isDir: Boolean, val ref: Any? = null, val writable: Boolean = false)

/** "Bild 2" before "Bild 10": digit runs compare as numbers, the rest case-insensitive. */
fun naturalCompare(a: String, b: String): Int {
    var i = 0; var j = 0
    while (i < a.length && j < b.length) {
        val ca = a[i]; val cb = b[j]
        if (ca.isDigit() && cb.isDigit()) {
            var ie = i; while (ie < a.length && a[ie].isDigit()) ie++
            var je = j; while (je < b.length && b[je].isDigit()) je++
            val na = a.substring(i, ie).trimStart('0'); val nb = b.substring(j, je).trimStart('0')
            // no overflow: a longer run is a bigger number, equal lengths compare as text
            if (na.length != nb.length) return na.length.compareTo(nb.length)
            val c = na.compareTo(nb)
            if (c != 0) return c
            i = ie; j = je
        } else {
            val c = ca.lowercaseChar().compareTo(cb.lowercaseChar())
            if (c != 0) return c
            i++; j++
        }
    }
    val rest = (a.length - i).compareTo(b.length - j)
    // equal in every respect that counts: keep the order stable and deterministic
    return if (rest != 0) rest else a.compareTo(b)
}

val naturalOrder: Comparator<String> = Comparator { a, b -> naturalCompare(a, b) }

/**
 * The folder as a row: files only, hidden (dot) names skipped, natural order, the opened file found by display name and
 * size (name alone when no size matches). The opened file stays in the row even when its name is hidden.
 */
fun folderRow(children: List<Child>, folderName: String, openedName: String, openedSize: Long): Row {
    val files = children.filter { !it.isDir && (!it.name.startsWith(".") || it.name == openedName && it.size == openedSize) }
        .sortedWith { a, b -> naturalCompare(a.name, b.name) }
    val items = files.map { Item(it.name, it.size, it.mtime, it.ref, it.writable) }
    val at = files.indexOfFirst { it.name == openedName && it.size == openedSize }.takeIf { it >= 0 }
        ?: files.indexOfFirst { it.name == openedName }.takeIf { it >= 0 } ?: 0
    return Row(items, at, folderName, false)
}

/** Document ids of ExternalStorageProvider (`primary:Download/Bild 2.jpg`): a path behind a volume and a colon. */
object DocIds {
    /** `/storage/emulated/0/Download/x` or `/sdcard/Download/x` as a document id, null for any other path. */
    fun ofPath(path: String?): String? {
        if (path == null) return null
        for (root in listOf("/storage/emulated/0/", "/sdcard/")) if (path.startsWith(root) && path.length > root.length) return "primary:" + path.removePrefix(root)
        return null
    }

    fun parent(docId: String): String? {
        val slash = docId.lastIndexOf('/')
        if (slash >= 0) return docId.substring(0, slash)
        val colon = docId.indexOf(':')
        return if (colon >= 0 && colon < docId.length - 1) docId.substring(0, colon + 1) else null
    }

    /** [docId] lies somewhere below the tree's document [treeId]. */
    fun inside(treeId: String, docId: String): Boolean =
        docId != treeId && (if (treeId.endsWith(":")) docId.startsWith(treeId) else docId.startsWith("$treeId/"))

    /** The folder [folderId] is the tree or lies below it. */
    fun covers(treeId: String, folderId: String): Boolean = folderId == treeId || inside(treeId, folderId)

    /** The folder the row of a file is made from once [treeId] is granted: its own folder when that is covered, else the tree. */
    fun folderFor(treeId: String, fileDocId: String?): String {
        val parent = fileDocId?.let { parent(it) }
        return if (parent != null && covers(treeId, parent)) parent else treeId
    }

    /** The name of a folder from its id, for when the provider does not say. */
    fun nameOf(docId: String): String = docId.substringAfterLast('/').substringAfter(':').ifEmpty { docId }
}
