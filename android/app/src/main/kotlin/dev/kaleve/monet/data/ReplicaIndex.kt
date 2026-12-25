package dev.kaleve.monet.data

import android.util.JsonReader
import android.util.JsonToken
import dev.kaleve.monet.core.*
import java.io.InputStreamReader
import java.security.DigestInputStream
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

data class SavedPoint(val file: File, val digest: String, val label: String, val created: Long, val count: Int)

fun JSONArray.objects(): List<JSONObject> = List(length()) { getJSONObject(it) }
fun JSONArray.strings(): List<String> = List(length()) { getString(it) }

/** The metadata of a full library can be larger than the app heap when
 * decoded as a tree of JSON objects. Keep the original file for export. */
class ReplicaIndex(file: File, digest: String, retain: Int = Int.MAX_VALUE, names: Boolean = false) {
    data class Row(val name: String, val folder: Boolean)
    val paths: List<Row>
    val label: String
    val selection: String
    val entries: List<SavedEntry>
    val count: Int
    val total: Int

    init {
        if (file.length() !in 1..MAX_INDEX.toLong()) throw BrokenReplica()
        val h = MessageDigest.getInstance("SHA-256")
        var version = 0
        var name: String? = null
        var key: String? = null
        var files = 0
        var size = 0
        var found = false
        val list = mutableListOf<SavedEntry>()
        val labels = mutableListOf<Row>()
        val seen = hashSetOf<List<String>>()
        val stream = DigestInputStream(file.inputStream().buffered(),h)
        JsonReader(InputStreamReader(stream,Charsets.UTF_8)).use { r ->
            r.beginObject()
            while (r.hasNext()) when (r.nextName()) {
                "version" -> version = r.nextInt()
                "label" -> name = r.nextString()
                "selection" -> key = r.nextString()
                "entries" -> {
                    if (found) throw BrokenReplica()
                    found = true
                    r.beginArray()
                    while (r.hasNext()) {
                        val entry = readEntry(r)
                        if (names) labels.add(Row(entry.path.joinToString("/"),entry.hash == null))
                        if (entry.hash != null) files++
                        if (size++ < retain) {
                            if (!seen.add(entry.path)) throw BrokenReplica()
                            list.add(entry)
                        }
                    }
                    r.endArray()
                }
                else -> r.skipValue()
            }
            r.endObject()
            if (r.peek() != JsonToken.END_DOCUMENT) throw BrokenReplica()
        }
        if (!found || version != 1 || h.digest().replicaHex() != digest) throw BrokenReplica()
        label = name ?: throw BrokenReplica()
        selection = key ?: throw BrokenReplica()
        entries = list
        paths = labels
        count = files
        total = size
    }

    private fun readEntry(r: JsonReader): SavedEntry {
        val path = mutableListOf<String>()
        var kind: String? = null
        var sha: String? = null
        var bytes = -1L
        var blocks: List<Piece>? = null
        r.beginObject()
        while (r.hasNext()) when (r.nextName()) {
            "path" -> {
                r.beginArray()
                while (r.hasNext()) {
                    val part = r.nextString()
                    if (path.size >= 256 || !validReplicaName(part)) throw BrokenReplica()
                    path.add(part)
                }
                r.endArray()
            }
            "kind" -> kind = r.nextString()
            "sha256" -> sha = r.nextString()
            "bytes" -> bytes = r.nextLong()
            "blocks" -> {
                val parts = mutableListOf<Piece>()
                r.beginArray()
                while (r.hasNext()) {
                    var hash: String? = null
                    var length = -1L
                    r.beginObject()
                    while (r.hasNext()) when (r.nextName()) {
                        "sha256" -> hash = r.nextString()
                        "bytes" -> length = r.nextLong()
                        else -> r.skipValue()
                    }
                    r.endObject()
                    if (length !in 1L..(8L shl 20)) throw BrokenReplica()
                    parts.add(Piece(hash ?: throw BrokenReplica(),length))
                }
                r.endArray()
                blocks = parts
            }
            else -> r.skipValue()
        }
        r.endObject()
        if (path.isEmpty()) throw BrokenReplica()
        if (kind == "folder") {
            if (bytes != 0L || sha != null || blocks != null) throw BrokenReplica()
            return SavedEntry(path,null,emptyList())
        }
        if (kind != "item" && kind != "doc" && kind != "version" && kind != "file") throw BrokenReplica()
        val whole = Piece(sha ?: throw BrokenReplica(),bytes)
        val pieces = blocks ?: listOf(whole)
        if (pieces.fold(0L) { total,b -> Math.addExact(total,b.bytes) } != bytes) throw BrokenReplica()
        return SavedEntry(path,whole.sha256,pieces)
    }

    data class Inventory(val points: List<SavedPoint>, val unreadable: Int)
    companion object {
        const val MAX_INDEX = 48 * 1024 * 1024
        fun inventory(root: File): Inventory {
            var damaged = 0
            val points = File(root,"indices").listFiles().orEmpty().filter {
                it.isFile && it.extension == "json"
            }.mapNotNull { f ->
                try {
                    val hash = f.nameWithoutExtension.substringAfter('-')
                    val index = ReplicaIndex(f,hash,retain=0)
                    SavedPoint(f,hash,index.label,f.name.substringBefore('-').toLong(),index.count)
                } catch (_: Exception) {
                    damaged++
                    null
                }
            }.sortedByDescending { it.created }
            return Inventory(points,damaged)
        }
    }
}
