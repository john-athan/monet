package dev.kaleve.monet.data

import android.content.ContentResolver
import android.net.Uri
import android.util.JsonWriter
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import androidx.core.net.toUri
import dev.kaleve.monet.core.BrokenReplica
import dev.kaleve.monet.core.PrivateReview
import dev.kaleve.monet.core.PRIVATE_BLOCK
import dev.kaleve.monet.core.PRIVATE_REQUEST
import dev.kaleve.monet.core.ReviewLimit
import dev.kaleve.monet.core.ReplicaDisk
import dev.kaleve.monet.core.forRecovery
import dev.kaleve.monet.core.replicaHex
import dev.kaleve.monet.core.validReplicaName
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.UUID

class MissingEntry(val name: String) : IOException()

/** Persisted picker grants only. Access errors abort the snapshot, including unreadable children. */
class ReplicaTrees(private val cr: ContentResolver) {
    private data class Node(val uri: Uri, val name: String, val dir: Boolean, val size: Long?, val time: Long)
    private val cols = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE,
        Document.COLUMN_SIZE,Document.COLUMN_LAST_MODIFIED)

    private fun root(tree: Uri) = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
    private fun query(uri: Uri, tree: Uri? = null): List<Node> {
        val cursor = cr.query(uri,cols,null,null,null) ?: throw IOException("unavailable")
        return cursor.use {
            if (it.extras.getBoolean(DocumentsContract.EXTRA_LOADING) || it.extras.containsKey(DocumentsContract.EXTRA_ERROR))
                throw IOException("not ready")
            buildList {
                while (it.moveToNext()) {
                    val child = if (tree == null) uri else DocumentsContract.buildDocumentUriUsingTree(tree,it.getString(0))
                    val name = it.getString(1) ?: throw BrokenReplica()
                    if (!validReplicaName(name)) throw BrokenReplica()
                    add(Node(child, name, it.getString(2) == Document.MIME_TYPE_DIR,
                        if (it.isNull(3)) null else it.getLong(3).takeIf { n -> n >= 0 },it.getLong(4)))
                }
            }
        }
    }

    private fun single(uri: Uri) = query(uri).singleOrNull() ?: throw IOException("no access")
    fun name(uri: Uri, tree: Boolean) = single(if (tree) root(uri) else uri).name

    /** Both the review and the worker walk the tree the provider actually exposes. */
    private fun walk(start: Node, tree: Uri?, inspect: (Node,List<String>) -> Unit, verify: Boolean): PrivateReview {
        val seen = hashSetOf<Uri>()
        val summary = PrivateReview(start.name)
        fun visit(node: Node, parents: List<String>) {
            if (!seen.add(node.uri)) throw BrokenReplica()
            val path = parents + node.name
            summary.add(path,node.dir,node.size)
            inspect(node,path)
            if (node.dir) {
                if (tree == null) throw BrokenReplica()
                val items = DocumentsContract.buildChildDocumentsUriUsingTree(tree,DocumentsContract.getDocumentId(node.uri))
                for (child in query(items,tree)) visit(child,path)
            }
            if (verify && single(node.uri) != node) throw IOException("changed during backup")
        }
        visit(start,emptyList())
        return summary.finish()
    }

    fun review(uri: Uri, tree: Boolean, check: () -> Unit): PrivateReview {
        val start = single(if (tree) root(uri) else uri)
        return walk(start,uri.takeIf { tree },{ _,_ -> check() },verify=false)
    }

    fun publish(source: PhoneSource, client: ReplicaClient, index: File) {
        client.check()
        val tree = source.uri.toUri()
        val start = single(if (source.tree) root(tree) else tree)
        val buffer = ByteArray(PRIVATE_BLOCK)
        try {
            JsonWriter(index.bufferedWriter()).use { writer ->
                writer.beginObject().name("selection").value("private:"+source.id)
                    .name("label").value(start.name).name("entries").beginArray()
                walk(start,tree.takeIf { source.tree },{ node,path ->
                    client.check()
                    if (index.length() > PRIVATE_REQUEST) throw ReviewLimit()
                    writer.beginObject().name("path").beginArray()
                    path.forEach { writer.value(it) }
                    writer.endArray().name("mtime").value(node.time)
                    if (node.dir) writer.name("kind").value("folder").name("bytes").value(0L)
                    else encodeFile(node,client,writer,buffer)
                    writer.endObject()
                },verify=true)
                writer.endArray().endObject()
            }
            client.publish(index)
        } finally { index.delete() }
    }

    private fun encodeFile(node: Node, client: ReplicaClient, writer: JsonWriter, buf: ByteArray) {
        val hash = MessageDigest.getInstance("SHA-256")
        var size = 0L
        writer.name("kind").value("file").name("blocks").beginArray()
        val stream = cr.openInputStream(node.uri) ?: throw IOException("no file")
        stream.use {
            while (true) {
                client.check()
                var n = 0
                while (n < buf.size) {
                    val got = it.read(buf,n,buf.size-n)
                    if (got < 0) break
                    if (got == 0) throw IOException("stalled")
                    n += got
                }
                if (n == 0) break
                size += n
                hash.update(buf,0,n)
                val part = client.uploadBlock(if (n == buf.size) buf else buf.copyOf(n))
                writer.beginObject().name("sha256").value(part.sha256).name("bytes").value(part.bytes).endObject()
            }
        }
        if (node.size != null && size != node.size) throw BrokenReplica()
        writer.endArray().name("bytes").value(size).name("sha256").value(hash.digest().replicaHex())
    }

    /** Create only new documents. Check every source before asking a provider to write anything. */
    fun restore(vault: File, point: SavedPoint, into: Uri, only: String? = null): String {
        val entries = ReplicaIndex(point.file,point.digest).entries.forRecovery(only)
        val disk = ReplicaDisk(vault,Long.MAX_VALUE)
        for (entry in entries) entry.hash?.let {
            try { disk.assemble(entry.parts,it) }
            catch (_: IOException) { throw MissingEntry(entry.path.joinToString("/")) }
        }
        fun create(parent: Uri, type: String, name: String): Uri {
            val result = DocumentsContract.createDocument(cr,parent,type,name) ?: throw IOException("cannot create")
            // Providers can rename a file on collision. The sidecar refers to exact names.
            if (single(result).name != name) throw IOException("unexpected name")
            return result
        }
        val name = "Monet " + point.digest.take(8) + " " + UUID.randomUUID().toString().take(6)
        val dir = create(root(into),Document.MIME_TYPE_DIR,name)
        val dirs = mutableMapOf<List<String>,Uri>(emptyList<String>() to dir)
        fun folder(path: List<String>): Uri = dirs[path] ?: run {
            val parent = folder(path.dropLast(1))
            create(parent,Document.MIME_TYPE_DIR,path.last()).also { dirs[path] = it }
        }
        for (entry in entries) {
            if (entry.hash == null) { folder(entry.path); continue }
            val file = create(folder(entry.path.dropLast(1)),"application/octet-stream",entry.path.last())
            val stream = cr.openOutputStream(file,"w") ?: throw IOException("cannot write")
            stream.use { disk.assemble(entry.parts,entry.hash,it) }
            val h = MessageDigest.getInstance("SHA-256")
            val input = cr.openInputStream(file) ?: throw IOException("cannot verify")
            input.use {
                val buf = ByteArray(128 * 1024)
                while (true) {
                    val n = it.read(buf)
                    if (n < 0) break
                    h.update(buf,0,n)
                }
            }
            if (h.digest().replicaHex() != entry.hash) throw BrokenReplica()
        }
        // A partial recovery must not disclose names or metadata from unrelated entries.
        if (only != null) return name
        val manifest = create(dir,"application/json","Monet-"+point.digest+".json")
        val out = cr.openOutputStream(manifest,"w") ?: throw IOException("cannot write")
        out.use { dst -> point.file.inputStream().use { it.copyTo(dst) } }
        val saved = MessageDigest.getInstance("SHA-256")
        val input = cr.openInputStream(manifest) ?: throw IOException("cannot verify")
        input.use {
            val buf = ByteArray(128 * 1024)
            while (true) {
                val n = it.read(buf)
                if (n < 0) break
                saved.update(buf,0,n)
            }
        }
        if (saved.digest().replicaHex() != point.digest) throw BrokenReplica()
        return name
    }
}
