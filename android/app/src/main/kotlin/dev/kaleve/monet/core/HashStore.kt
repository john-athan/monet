package dev.kaleve.monet.core

/** What the phone knows about one MediaStore row. */
data class Seen(
    val id: Long,
    val size: Long,
    val modified: Long,
    val sha256: String,
    val onServer: Boolean,
    val uploadedAt: Long,
    val video: Boolean,
)

/**
 * Remembers sha256 per MediaStore row. A row counts only while id, size and
 * date_modified are all unchanged; an edited photo is hashed again.
 */
interface HashStore {
    fun get(id: Long, size: Long, modified: Long): Seen?
    fun put(seen: Seen)
    fun markOnServer(id: Long, atMillis: Long)
    fun all(): List<Seen>
    fun remove(ids: Collection<Long>)
}

class MemoryHashStore : HashStore {
    private val rows = LinkedHashMap<Long, Seen>()
    override fun get(id: Long, size: Long, modified: Long): Seen? =
        rows[id]?.takeIf { it.size == size && it.modified == modified }
    override fun put(seen: Seen) { rows[seen.id] = seen }
    override fun markOnServer(id: Long, atMillis: Long) {
        rows[id]?.let { rows[id] = it.copy(onServer = true, uploadedAt = if (it.uploadedAt == 0L) atMillis else it.uploadedAt) }
    }
    override fun all(): List<Seen> = rows.values.toList()
    override fun remove(ids: Collection<Long>) { ids.forEach { rows.remove(it) } }
}

/** An absent choice is a legacy installation. Pairing again always starts with no sources. */
fun onByDefault(bucket: String, pairedAgain: Boolean = false, choices: Set<String>? = null): Boolean =
    !pairedAgain && (bucket == "Camera" || bucket == "Screenshots") && (choices == null || bucket in choices)

/** One row of MediaStore as the scanner reads it. */
data class Local(
    val id: Long, val size: Long, val modified: Long, val video: Boolean,
    val bucketId: Long, val bucket: String, val name: String, val takenMs: Long,
)

data class Folder(val id: Long, val name: String, val photos: Int, val videos: Int, val on: Boolean)

/** MediaStore stops listing a bucket when the final photo is removed.
 * The owner must still be able to stop future uploads from that folder. */
fun photoFolders(locals: List<Local>, saved: Map<Long, String>, enabled: (Long, String) -> Boolean): List<Folder> {
    val buckets = locals.groupBy { it.bucketId }
    val list = buckets.mapTo(mutableListOf()) { (id, items) ->
        val name = items.first().bucket
        val videos = items.count { it.video }
        Folder(id, name, items.size - videos, videos, enabled(id, name))
    }
    for ((id, name) in saved) {
        if (id !in buckets && enabled(id, name)) list.add(Folder(id, name, 0, 0, true))
    }
    return list.sortedWith(compareByDescending<Folder> { it.name == "Camera" }
        .thenByDescending { it.photos + it.videos }.thenBy { it.name })
}

/** Rows in enabled folders that the server does not have confirmed yet. */
fun pending(locals: List<Local>, enabled: Set<Long>, store: HashStore): List<Local> =
    locals.filter { it.bucketId in enabled && store.get(it.id, it.size, it.modified)?.onServer != true }

/** How often the server is asked again about what it once had. */
const val RECHECK_MS = 20 * 3_600_000L

/** "On the server" is what the server said once. It can lose a photo later, so ask again about everything in the
 * enabled folders; what [missing] names is pending again. What the owner deleted there on purpose the server still
 * calls present, so this brings nothing back that was meant to go. Returns how many rows are pending again. */
fun recheck(locals: List<Local>, enabled: Set<Long>, store: HashStore, missing: (List<String>) -> Set<String>): Int {
    var lost = 0
    for (part in confirmed(locals, store, enabled).map { it.second }.chunked(1000)) {
        val gone = missing(part.map { it.sha256 }.distinct())
        for (s in part) if (s.sha256 in gone) { store.put(s.copy(onServer = false)); lost++ }
    }
    return lost
}

/** Rows whose current state the store has confirmed on the server: candidates for freeing space. */
fun confirmed(locals: List<Local>, store: HashStore, enabled: Set<Long>): List<Pair<Local, Seen>> =
    locals.mapNotNull { l ->
        if (l.bucketId !in enabled) null else store.get(l.id, l.size, l.modified)?.takeIf { it.onServer }?.let { l to it }
    }
