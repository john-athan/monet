package dev.kaleve.monet.core

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID

private val shaPattern = Regex("[a-f0-9]{64}")
fun matchesGrant(key: String, selection: String, digest: String): Boolean {
    if (!shaPattern.matches(digest)) return false
    return if (key.startsWith("saved:")) key == "saved:$digest" && selection.startsWith("private:")
        else key == selection
}
fun validReplicaName(name: String) = name.isNotEmpty() && name != "." && name != ".." &&
    name.none { it == '/' || it == '\\' || it == '\u0000' }
fun ByteArray.replicaHex(): String = joinToString("") { "%02x".format(it) }
fun replicaSha(data: ByteArray) = MessageDigest.getInstance("SHA-256").digest(data).replicaHex()
data class Piece(val sha256: String, val bytes: Long) {
    init { require(shaPattern.matches(sha256) && bytes >= 0) }
}
class ReplicaLimit(val shortfall: Long) : IOException()
class BrokenReplica : IOException()

/** Bytes in this app's private noBackupFilesDir. Partial writes are never restore points. */
class ReplicaDisk(private val root: File, private val limit: Long, private val reserve: Long = 512L shl 20) {
    private val objects = File(root, "objects").apply { mkdirs() }
    var usage = root.walkTopDown().filter { it.isFile }.sumOf { it.length() }
        private set
    private fun path(p: Piece) = File(File(objects, p.sha256.take(2)),p.sha256)
    private fun hash(file: File): String {
        val h = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { stream ->
            val buf = ByteArray(128 * 1024)
            while (true) {
                val n = stream.read(buf)
                if (n < 0) break
                h.update(buf,0,n)
            }
        }
        return h.digest().replicaHex()
    }
    fun has(p: Piece): Boolean {
        val f = path(p)
        return f.isFile && !Files.isSymbolicLink(f.toPath()) && f.length() == p.bytes && hash(f) == p.sha256
    }

    fun roomFor(extra: Long) {
        if (extra < 0) throw BrokenReplica()
        if (extra == 0L) return
        val remaining = minOf(limit - usage,root.usableSpace - reserve)
        if (extra > remaining) throw ReplicaLimit(extra - remaining.coerceAtLeast(0))
    }

    /** Read existing objects before any downloads. Allow an exact fit and a resumed
     * transfer. A large grant that cannot fit must leave room for the next one. */
    fun preflight(pieces: Sequence<Piece>, index: File, bytes: Long, digest: String): List<Piece> {
        var extra = if (index.isFile && index.length() == bytes && hash(index) == digest) 0L else bytes
        val missing = mutableListOf<Piece>()
        val sizes = hashMapOf<String,Long>()
        for (p in pieces) {
            val known = sizes.putIfAbsent(p.sha256,p.bytes)
            if (known != null) {
                if (known != p.bytes) throw BrokenReplica()
                continue
            }
            if (has(p)) continue
            val partial = File(path(p).parentFile,p.sha256 + ".part")
            val offset = partial.length().takeIf { it <= p.bytes } ?: 0L
            extra = Math.addExact(extra,p.bytes - offset)
            missing.add(p)
        }
        roomFor(extra)
        return missing
    }

    fun receive(p: Piece, write: (Long, OutputStream) -> kotlin.Unit) {
        if (has(p)) return
        val dest = path(p)
        dest.parentFile!!.mkdirs()
        val part = File(dest.parentFile, p.sha256 + ".part")
        if (part.length() > p.bytes) {
            val old = part.length()
            if (!part.delete()) throw BrokenReplica()
            usage -= old
        }
        val offset = part.length()
        roomFor(p.bytes - offset)
        try {
            FileOutputStream(part,true).use {
                if (offset < p.bytes) write(offset,it)
                it.fd.sync()
            }
        } finally { usage += part.length() - offset }
        if (part.length() != p.bytes) throw BrokenReplica()
        if (hash(part) != p.sha256) {
            val old = part.length()
            if (part.delete()) usage -= old
            throw BrokenReplica()
        }
        if (dest.exists()) Files.move(dest.toPath(),File(dest.parentFile, dest.name + "." + UUID.randomUUID() + ".damaged").toPath())
        Files.move(part.toPath(),dest.toPath(),StandardCopyOption.ATOMIC_MOVE)
        if (!has(p)) throw BrokenReplica()
    }

    fun assemble(pieces: List<Piece>, expected: String, output: OutputStream? = null) {
        val h = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(128 * 1024)
        for (piece in pieces) {
            val file = path(piece)
            if (!file.isFile || Files.isSymbolicLink(file.toPath()) || file.length() != piece.bytes) throw BrokenReplica()
            file.inputStream().use { stream ->
                while (true) {
                    val n = stream.read(buf)
                    if (n < 0) break
                    h.update(buf,0,n)
                    output?.write(buf,0,n)
                }
            }
        }
        if (h.digest().replicaHex() != expected) throw BrokenReplica()
    }

    /** Hold only one buffered chunk while downloading the index. The final JSON
     * path becomes visible only after every required file passed verification. */
    fun withIndex(target: File, sha: String, load: (OutputStream) -> kotlin.Unit, verify: (File) -> kotlin.Unit) {
        if (!shaPattern.matches(sha)) throw BrokenReplica()
        if (target.isFile && !Files.isSymbolicLink(target.toPath()) && hash(target) == sha) {
            verify(target)
            return
        }
        target.parentFile!!.mkdirs()
        val temp = File(target.parentFile,"$sha.index.part")
        if (temp.exists()) {
            val partial = temp.length()
            if (!temp.delete()) throw BrokenReplica()
            usage -= partial
        }
        val original = target.length()
        var accounted = 0L
        try {
            FileOutputStream(temp).use { stream ->
                val out = object : OutputStream() {
                    override fun write(b: Int) = write(byteArrayOf(b.toByte()),0,1)
                    override fun write(data: ByteArray, offset: Int, length: Int) {
                        roomFor(length.toLong())
                        stream.write(data,offset,length)
                        accounted += length
                        usage += length
                    }
                }
                load(out)
                stream.fd.sync()
            }
            if (hash(temp) != sha) throw BrokenReplica()
            verify(temp)
            if (hash(temp) != sha) throw BrokenReplica()
            Files.move(temp.toPath(),target.toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING)
            accounted = 0
            usage -= original
            if (hash(target) != sha) throw BrokenReplica()
        } finally {
            if (temp.delete()) usage -= accounted
        }
    }
}
