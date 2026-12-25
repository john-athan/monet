package dev.kaleve.monet.core

import java.io.IOException

class ReviewLimit : IOException()
const val PRIVATE_BLOCK = 4 shl 20
const val PRIVATE_REQUEST = 16 shl 20

/** A read-only count of what the selected document provider exposes. No file contents or names go online. */
class PrivateReview(val name: String) {
    var files = 0
        private set
    var folders = 0
        private set
    var bytes = 0L
        private set
    var unknown = 0
        private set
    var hidden = 0
        private set
    private val seen = hashSetOf<String>()
    private var minimum = 0L

    fun add(path: List<String>, folder: Boolean, size: Long?) {
        if (path.firstOrNull() != name || !validReplicaName(path.last()) || path.last().toByteArray().size > 255)
            throw BrokenReplica()
        if (path.size > 256 || seen.size >= 100000) throw ReviewLimit()
        val key = path.joinToString("/")
        if (!seen.add(key)) throw BrokenReplica()
        // Lower bound on the wire size. The exact length is also checked just before publishing.
        val known = if (!folder && size != null && size >= 0L) size else 0L
        val chunks = if (known == 0L) 0L else 1 + (known - 1) / PRIVATE_BLOCK
        minimum += key.toByteArray().size + (if (folder) 40 else 120) + chunks * 86
        if (minimum > PRIVATE_REQUEST || Long.MAX_VALUE - bytes < known) throw ReviewLimit()
        if (path.last().startsWith(".")) hidden++
        if (folder) folders++ else {
            files++
            if (size == null || size < 0L) unknown++
            bytes += known
        }
    }

    /** The UI needs counts only. Avoid retaining every name after the provider walk. */
    fun finish(): PrivateReview = apply { seen.clear() }
}
