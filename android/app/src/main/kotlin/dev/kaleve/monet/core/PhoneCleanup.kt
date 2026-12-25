package dev.kaleve.monet.core

data class PhotoReceipts(val verified: Set<String>, val secondary: Set<String>)

class PhoneReview(val examined: Int, private val matches: List<Pair<Local,Seen>>, val secondary: Set<Long>) {
    val files = matches.map { it.first }
    fun selected(includeSingle: Boolean) = if (includeSingle) files else files.filter { it.id in secondary }

    /** Recheck precisely the chosen files. If a copy vanished while the dialog
     * was open, never silently accept fewer copies or substitute another file. */
    fun confirm(
        includeSingle: Boolean,
        server: (List<String>) -> PhotoReceipts,
        hash: (Local) -> String?,
        progress: (Int) -> kotlin.Unit = {},
    ): List<Local>? {
        val chosen = matches.filter { includeSingle || it.first.id in secondary }
        if (chosen.isEmpty()) return null
        val again = reviewPhone(chosen,server,hash,progress)
        if (again.files.size != chosen.size || !again.secondary.containsAll(secondary)) return null
        return again.files
    }
}

/** Server deduplication also recognises trash. For a deletion request require
 * positive evidence of a live original and re-read the actual phone bytes. */
fun reviewPhone(
    candidates: List<Pair<Local,Seen>>,
    server: (List<String>) -> PhotoReceipts,
    hash: (Local) -> String?,
    progress: (Int) -> kotlin.Unit = {},
): PhoneReview {
    val safe = ArrayList<Pair<Local,Seen>>()
    val secondary = HashSet<Long>()
    var start = 0
    while (start < candidates.size) {
        var end = start
        var bytes = 0L
        while (end < candidates.size && end - start < 64) {
            val size = candidates[end].first.size
            if (end > start && size > (128L shl 20) - bytes) break
            bytes += size
            end++
        }
        val batch = candidates.subList(start,end)
        val receipt = server(batch.map { it.second.sha256 }.distinct())
        for ((file,seen) in batch) {
            if (seen.sha256 in receipt.verified && hash(file) == seen.sha256) {
                safe.add(file to seen)
                if (seen.sha256 in receipt.secondary) secondary.add(file.id)
            }
            progress(++start)
        }
    }
    return PhoneReview(candidates.size,safe,secondary)
}
