package dev.kaleve.monet.viewer

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import java.io.File

private const val EXTERNAL_STORAGE = "com.android.externalstorage.documents"

/**
 * The row of the viewer. Opened with files (VIEW, SEND): those files, or the folder they lie in when a folder grant that
 * contains it is already persisted. [widenTo] turns a single file into its folder after the user granted one.
 * Everything here blocks on the provider, so the first [row] call happens on a request thread, not on the main thread.
 */
class Library(private val ctx: Context, @Volatile private var uris: List<Uri>, private val selection: File? = null) {
    private val cr: ContentResolver = ctx.contentResolver
    @Volatile private var current: Row? = null

    /** The folder the row is made from, when it is one granted as a tree: where siblings and file actions live. */
    private class Grant(val tree: Uri, val folderId: String, val writable: Boolean)
    @Volatile private var grant: Grant? = null

    fun row(): Row = current ?: synchronized(this) { current ?: build().also { current = it } }

    private fun build(): Row {
        val items = uris.map { item(it) }
        if (uris.size != 1) return Row(items, 0, null, false)
        val only = uris[0]
        val id = docIdOf(only)
        if (id != null) {
            for (p in cr.persistedUriPermissions) {
                if (!p.isReadPermission || !DocumentsContract.isTreeUri(p.uri) || p.uri.authority != id.first) continue
                val tree = DocumentsContract.getTreeDocumentId(p.uri)
                if (DocIds.inside(tree, id.second)) fromTree(p.uri, id.second, items[0])?.let { return it }
            }
        }
        return Row(items, 0, null, canWiden = id != null)
    }

    /** The folder the user just granted becomes the row (the opened file's own folder when the grant covers it). */
    fun widenTo(tree: Uri): Boolean {
        val only = uris.singleOrNull() ?: return false
        val id = docIdOf(only)?.takeIf { it.first == tree.authority }
        val row = fromTree(tree, id?.second, item(only)) ?: return false
        current = row
        return true
    }

    /** Where the folder picker starts: the folder of the file, when the provider says where that is. */
    fun pickerStart(): Uri? {
        val id = docIdOf(uris.singleOrNull() ?: return null) ?: return null
        val parent = DocIds.parent(id.second) ?: return null
        return DocumentsContract.buildDocumentUri(id.first, parent)
    }

    // The document id of a file, with its authority, when it is one a folder grant can name.
    private fun docIdOf(uri: Uri, depth: Int = 0): Pair<String, String>? = try {
        when {
            uri.scheme == "file" -> DocIds.ofPath(uri.path)?.let { EXTERNAL_STORAGE to it }
            DocumentsContract.isDocumentUri(ctx, uri) -> if (uri.authority == EXTERNAL_STORAGE) EXTERNAL_STORAGE to DocumentsContract.getDocumentId(uri) else null
            uri.authority == MediaStore.AUTHORITY && depth == 0 -> mediaDocId(uri)
            else -> null
        }
    } catch (_: Exception) { null }

    // A MediaStore row names its folder (RELATIVE_PATH on the primary volume), which is a document id as well.
    private fun mediaDocId(uri: Uri): Pair<String, String>? {
        cr.query(uri, arrayOf(MediaStore.MediaColumns.RELATIVE_PATH, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.VOLUME_NAME), null, null, null)?.use { c ->
            if (c.moveToFirst() && c.getString(2) == MediaStore.VOLUME_EXTERNAL_PRIMARY) {
                val dir = c.getString(0) ?: return null
                val name = c.getString(1) ?: return null
                return EXTERNAL_STORAGE to "primary:" + dir + name
            }
        }
        return null
    }

    private fun fromTree(tree: Uri, fileDocId: String?, opened: Item): Row? {
        val treeId = DocumentsContract.getTreeDocumentId(tree)
        val folder = if (fileDocId == null) treeId else DocIds.folderFor(treeId, fileDocId)
        return listFolder(tree, folder, opened.name, opened.size, allowEmpty = false)
    }

    private fun listFolder(tree: Uri, folder: String, openedName: String, openedSize: Long, allowEmpty: Boolean): Row? {
        val writable = treeWritable(tree)
        val kids = children(tree, folder, writable) ?: return null
        val name = name(DocumentsContract.buildDocumentUriUsingTree(tree, folder)) ?: DocIds.nameOf(folder)
        val row = folderRow(kids, name, openedName, openedSize).takeIf { allowEmpty || it.items.isNotEmpty() } ?: return null
        grant = Grant(tree, folder, writable)
        return row
    }

    private fun treeWritable(tree: Uri): Boolean = cr.persistedUriPermissions.any { it.uri == tree && it.isWritePermission }

    /** The folder's document Uri when the row is a granted folder with write access: siblings and file actions need it. */
    fun writableFolder(): Uri? = grant?.takeIf { it.writable }?.let { DocumentsContract.buildDocumentUriUsingTree(it.tree, it.folderId) }

    /** Every name in the folder (hidden files and subfolders too), for clashes; null without a granted folder. */
    fun names(): Set<String>? = grant?.let { g -> children(g.tree, g.folderId, false)?.map { it.name }?.toSet() }

    /** Reads the row again after a change. [focus] is the name to show; a granted folder is listed anew (it may be empty now). */
    fun reread(focus: String?): Row {
        val g = grant
        val fresh = if (g != null) listFolder(g.tree, g.folderId, focus ?: "", -1, allowEmpty = true) else null
        if (fresh != null) { current = fresh; return fresh }
        current = null
        return row()
    }

    /** The provider's present view of one file. */
    fun fresh(uri: Uri): Item = item(uri)

    /** The text selected in another app is a file of our own ([Selection]): the page may rewrite and rename it. */
    fun isSelection(uri: Uri): Boolean = selection != null && uri.scheme == "file" && File(uri.path ?: "").parentFile == selection.parentFile

    fun renameSelection(uri: Uri, name: String): Boolean {
        val from = File(uri.path ?: return false)
        val to = File(from.parentFile, name)
        if (to.exists() || !from.renameTo(to)) return false
        uris = uris.map { if (it == uri) Uri.fromFile(to) else it }
        current = null
        return true
    }

    fun displayName(uri: Uri): String? = name(uri)

    // Writable: this app holds a write grant for the Uri (the sender's, or a persisted tree) and a document says it can be written.
    private fun writableUri(uri: Uri): Boolean = try {
        if (isSelection(uri)) false // for the user it is not a file yet: saving asks for a place
        else if (uri.scheme == "file") File(uri.path ?: "").canWrite()
        else if (ctx.checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != PackageManager.PERMISSION_GRANTED) false
        else if (DocumentsContract.isDocumentUri(ctx, uri)) cr.query(uri, arrayOf(DocumentsContract.Document.COLUMN_FLAGS), null, null, null)?.use {
            it.moveToFirst() && !it.isNull(0) && it.getInt(0) and DocumentsContract.Document.FLAG_SUPPORTS_WRITE != 0
        } ?: false
        else true
    } catch (_: Exception) { false }

    private fun children(tree: Uri, folderId: String, treeWritable: Boolean): List<Child>? = try {
        val dir = DocumentsContract.buildChildDocumentsUriUsingTree(tree, folderId)
        val cols = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED, DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_FLAGS,
        )
        val out = ArrayList<Child>()
        cr.query(dir, cols, null, null, null)?.use { c ->
            while (c.moveToNext()) out += Child(
                name = c.getString(1) ?: continue, size = if (c.isNull(2)) 0 else c.getLong(2), mtime = if (c.isNull(3)) 0 else c.getLong(3),
                isDir = c.getString(4) == DocumentsContract.Document.MIME_TYPE_DIR,
                ref = DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0)),
                writable = treeWritable && !c.isNull(5) && c.getInt(5) and DocumentsContract.Document.FLAG_SUPPORTS_WRITE != 0,
            )
        } ?: return null
        out
    } catch (_: Exception) { null }

    private fun name(uri: Uri): String? = try {
        cr.query(uri, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
    } catch (_: Exception) { null }

    /** Name, size and modified time of one file, from whatever the provider offers. */
    private fun item(uri: Uri): Item {
        var name: String? = null; var size = -1L; var mtime = 0L
        if (uri.scheme == "file") {
            val f = File(uri.path ?: "")
            name = f.name; size = f.length(); mtime = f.lastModified()
        } else try {
            cr.query(uri, null, null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    fun col(n: String) = c.getColumnIndex(n).takeIf { it >= 0 && !c.isNull(it) }
                    col(OpenableColumns.DISPLAY_NAME)?.let { name = c.getString(it) }
                    col(OpenableColumns.SIZE)?.let { size = c.getLong(it) }
                    col(DocumentsContract.Document.COLUMN_LAST_MODIFIED)?.let { mtime = c.getLong(it) }
                        ?: col(MediaStore.MediaColumns.DATE_MODIFIED)?.let { mtime = c.getLong(it) * 1000 }
                }
            }
        } catch (_: Exception) { /* a provider that will not say: the descriptor below may */ }
        if (size < 0) size = try { cr.openFileDescriptor(uri, "r")?.use { it.statSize } ?: -1 } catch (_: Exception) { -1 }
        return Item(name ?: uri.lastPathSegment?.substringAfterLast('/') ?: "Datei", size, mtime, uri, writableUri(uri))
    }
}
