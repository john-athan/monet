package dev.kaleve.monet.data

import dev.kaleve.device.ApiError
import dev.kaleve.monet.core.BrokenReplica
import dev.kaleve.monet.core.Piece
import dev.kaleve.monet.core.PRIVATE_REQUEST
import dev.kaleve.monet.core.ReviewLimit
import dev.kaleve.monet.core.ReplicaDisk
import dev.kaleve.monet.core.matchesGrant
import dev.kaleve.monet.core.replicaSha
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.util.concurrent.CancellationException

/** Uses the existing device token, but a replica grant can be denied without unpairing the phone. */
class ReplicaClient(private val api: Api, private val stopped: () -> Boolean) {
    fun check() { if (stopped()) throw CancellationException() }
    fun request(path: String, json: JSONObject? = null): JSONObject {
        check()
        val c = api.open("/api/replicas/$path",if (json == null) "GET" else "POST")
        c.readTimeout = 120_000
        try {
            val (code, response) = api.send(c,json)
            if (code !in 200..299) throw ApiError(code)
            return JSONObject(response)
        } finally { c.disconnect() }
    }

    private fun read(c: HttpURLConnection, max: Long, out: OutputStream): Long {
        val buf = ByteArray(128 * 1024)
        var read = 0L
        c.inputStream.use {
            while (true) {
                check()
                val n = it.read(buf)
                if (n < 0) break
                read += n
                if (read > max) throw BrokenReplica()
                out.write(buf,0,n)
            }
        }
        return read
    }

    fun uploadBlock(bytes: ByteArray): Piece {
        check()
        val sha = replicaSha(bytes)
        val need = request("need", JSONObject().put("hashes",JSONArray().put(sha))).getJSONArray("missing")
        check()
        if (need.length() > 0) {
            val c = api.open("/api/replicas/block/$sha","PUT")
            c.doOutput = true
            c.setFixedLengthStreamingMode(bytes.size)
            c.setRequestProperty("Content-Type","application/octet-stream")
            try {
                c.outputStream.use { it.write(bytes) }
                if (c.responseCode !in 200..299) throw ApiError(c.responseCode)
            } finally { c.disconnect() }
        }
        return Piece(sha,bytes.size.toLong())
    }

    fun publish(index: File) {
        check()
        val size = index.length()
        if (size !in 1L..PRIVATE_REQUEST.toLong()) throw ReviewLimit()
        val c = api.open("/api/replicas/publish","POST")
        try {
            c.readTimeout = 120_000
            c.doOutput = true
            c.setFixedLengthStreamingMode(size)
            c.setRequestProperty("Content-Type","application/json")
            index.inputStream().use { input ->
                c.outputStream.use { output ->
                    val buf = ByteArray(128 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        check()
                        output.write(buf,0,n)
                    }
                }
            }
            if (c.responseCode !in 200..299) throw ApiError(c.responseCode)
            JSONObject(api.body(c)).getString("digest")
        } finally { c.disconnect() }
    }

    private fun confirm(key: String, digest: String, ok: Boolean) {
        request("verified",JSONObject().put("selection",key).put("digest",digest).put("ok",ok))
    }

    fun receive(key: String, root: File, disk: ReplicaDisk) {
        val point = request("prepare",JSONObject().put("selection",key))
        val digest = point.getString("digest")
        val selection = point.getString("selection")
        if (!matchesGrant(key,selection,digest)) throw BrokenReplica()
        val time = point.getLong("created")
        try {
            val target = File(root,"indices/$time-$digest.json")
            disk.withIndex(target,digest,{ out ->
                val c = api.open("/api/replicas/index/$digest","GET")
                try {
                    if (c.responseCode != 200) throw ApiError(c.responseCode)
                    read(c,ReplicaIndex.MAX_INDEX.toLong(),out)
                } finally { c.disconnect() }
            }) { staged ->
                val index = ReplicaIndex(staged,digest)
                if (index.selection != selection) throw BrokenReplica()
                val parts = index.entries.asSequence().flatMap { it.parts }.onEach { check() }
                for (p in disk.preflight(parts,staged,staged.length(),digest)) {
                    check()
                    disk.receive(p) { offset, out ->
                        val req = api.open("/api/replicas/data/$digest/" + p.sha256,"GET")
                        req.setRequestProperty("Range","bytes=$offset-")
                        try {
                            if (req.responseCode != 206) throw ApiError(req.responseCode)
                            if (req.getHeaderField("Content-Range") != "bytes $offset-"+(p.bytes-1)+"/"+p.bytes) throw BrokenReplica()
                            if (read(req,p.bytes-offset,out) != p.bytes-offset) throw IOException("partial")
                        } finally { req.disconnect() }
                    }
                }
                for (entry in index.entries) {
                    val sha = entry.hash ?: continue
                    check()
                    if (entry.parts.singleOrNull()?.sha256 != sha) disk.assemble(entry.parts,sha)
                }
                check()
            }
        } catch (e: Exception) {
            try { confirm(key,digest,false) } catch (_: Exception) { /* the next check retries */ }
            throw e
        }
        confirm(key,digest,true)
    }
}
