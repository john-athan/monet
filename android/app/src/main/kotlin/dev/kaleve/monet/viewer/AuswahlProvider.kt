package dev.kaleve.monet.viewer

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException

/**
 * Hands one temporary file (a selected text, an attachment) to the app the user picks under "In anderer App öffnen".
 * Not exported: an app reads a file only with the grant that travels with the intent, and only reads it. Nothing
 * outside the folder of [Selection] can be named.
 */
class AuswahlProvider : ContentProvider() {
    override fun onCreate() = true

    private fun file(uri: Uri): File = shared(File(context!!.cacheDir, FOLDER), uri.pathSegments) ?: throw FileNotFoundException("not shared")

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (mode != "r") throw SecurityException("read only")
        return ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun getType(uri: Uri): String =
        uri.lastPathSegment?.substringAfterLast('.', "")?.let { MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.lowercase()) }
            ?: "application/octet-stream"

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
        val file = try { file(uri) } catch (_: FileNotFoundException) { null }
        val columns = (projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE))
            .filter { it == OpenableColumns.DISPLAY_NAME || it == OpenableColumns.SIZE }
        return MatrixCursor(columns.toTypedArray(), 1).apply {
            if (file != null) addRow(columns.map { if (it == OpenableColumns.SIZE) file.length() else file.name })
        }
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri = throw UnsupportedOperationException("read only")
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = throw UnsupportedOperationException("read only")
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = throw UnsupportedOperationException("read only")

    companion object {
        const val FOLDER = "auswahl"

        fun uriFor(context: Context, file: File): Uri {
            val path = file.canonicalFile.toRelativeString(File(context.cacheDir, FOLDER).canonicalFile)
            val uri = Uri.Builder().scheme("content").authority(context.packageName + ".auswahl").appendPath(FOLDER)
            path.split('/').forEach { uri.appendPath(it) }
            return uri.build()
        }

        /**
         * The file that the decoded segments of a Uri name under [root], or null. The segments are "auswahl" and the
         * path below [root]; a separator inside one, "." or "..", or a link that leads out name nothing.
         */
        fun shared(root: File, segments: List<String>): File? {
            if (segments.size < 2 || segments[0] != FOLDER) return null
            val below = segments.drop(1)
            if (below.any { it.isEmpty() || it == "." || it == ".." || '/' in it || '\u0000' in it }) return null
            val file = File(root, below.joinToString("/")).canonicalFile
            return file.takeIf { it.path.startsWith(root.canonicalPath + "/") && it.isFile }
        }
    }
}
