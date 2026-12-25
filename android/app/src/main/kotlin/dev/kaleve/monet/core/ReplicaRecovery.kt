package dev.kaleve.monet.core

import java.io.IOException

data class SavedEntry(val path: List<String>, val hash: String?, val parts: List<Piece>)
data class ReplicaCheck(val verified: Int, val failed: Int, val examples: List<String>)

/** Only an exact path from the verified index can narrow a restore. A typo must never expand it. */
fun List<SavedEntry>.forRecovery(only: String?): List<SavedEntry> {
    if (only == null) return this
    val parts = only.split('/')
    if (!parts.all(::validReplicaName)) throw BrokenReplica()
    val match = singleOrNull { it.path == parts } ?: throw BrokenReplica()
    if (match.hash != null) return listOf(match)
    return filter { it.path.size >= parts.size && it.path.subList(0,parts.size) == parts }
}

fun ReplicaDisk.checkLocal(entries: List<SavedEntry>, check: () -> kotlin.Unit = {}): ReplicaCheck {
    var verified = 0
    var failed = 0
    val examples = mutableListOf<String>()
    for (entry in entries) {
        val hash = entry.hash ?: continue
        check()
        try {
            assemble(entry.parts,hash)
            verified++
        } catch (_: IOException) {
            failed++
            if (examples.size < 8) examples.add(entry.path.joinToString("/"))
        }
    }
    return ReplicaCheck(verified,failed,examples)
}
