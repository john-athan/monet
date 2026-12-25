package dev.kaleve.monet.viewer

import android.net.Uri
import dev.kaleve.monet.core.Chunk
import dev.kaleve.monet.core.Step
import dev.kaleve.monet.core.afterChunk
import dev.kaleve.monet.core.nextChunk
import dev.kaleve.monet.data.Settings
import java.io.IOException
import java.security.MessageDigest

/** Keep the resulting link on the server that received the upload. */
sealed interface Uploaded {
    data class Done(val url: String) : Uploaded
    data object NotPaired : Uploaded
    data object Failed : Uploaded
}

/** One file into the owner's library, with the backup's own calls (hash, check, 16 MiB chunks, source android). Blocks. */
class Uploader(private val settings: Settings, private val files: FileAccess) {

    fun upload(item: Item): Uploaded {
        val uri = item.ref as? Uri ?: return Uploaded.Failed
        val connection = settings.connection() ?: return Uploaded.NotPaired
        val total = item.size
        if (total <= 0) return Uploaded.Failed
        try {
            val sha = hash(uri) ?: return Uploaded.Failed
            if (connection.generation != settings.generation) return Uploaded.NotPaired
            val api = connection.api
            // The server answers a known hash from the first chunk it sees, whatever that chunk holds, so a file it already
            // has costs one byte, and the answer still names the row to open.
            var known = sha !in api.check(listOf(sha))
            var offset = 0L; var stalls = 0; var drops = 0
            while (true) {
                if (connection.generation != settings.generation) return Uploaded.NotPaired
                val c = (if (known) Chunk(0, 1) else nextChunk(offset, total)) ?: return Uploaded.Failed
                val r = try {
                    val body = files.open(uri, c.offset, c.length) ?: return Uploaded.Failed
                    body.use {
                        api.putChunk(sha, c.offset, total, item.name, item.mtime / 1000, c.length, it, beforeWrite = {
                            if (connection.generation != settings.generation) throw IOException("pairing changed")
                        }) {}
                    }
                } catch (e: IOException) {
                    if (connection.generation != settings.generation) return Uploaded.NotPaired
                    if (e is dev.kaleve.device.Unauthorized || ++drops > 3) throw e
                    Thread.sleep(2_000L * drops); continue
                }
                pathOf(r.body)?.let {
                    if (connection.generation != settings.generation) return Uploaded.NotPaired
                    return Uploaded.Done(connection.server.trimEnd('/') + it)
                }
                if (known) { known = false; offset = r.received ?: 0L; continue }  // it was not there after all: send it
                if (r.status >= 500) { if (++drops > 3) return Uploaded.Failed; Thread.sleep(2_000L * drops); continue }
                when (val step = afterChunk(r.status, r.received, c.offset, c.length, total, stalls)) {
                    is Step.Continue -> { stalls = if (step.offset == offset) stalls + 1 else 0; offset = step.offset }
                    Step.Done, is Step.Fail -> return Uploaded.Failed
                }
            }
        } catch (_: IOException) { return Uploaded.Failed }
    }

    private fun hash(uri: Uri): String? {
        val md = MessageDigest.getInstance("SHA-256")
        (files.open(uri, 0, -1) ?: return null).use { s ->
            val buf = ByteArray(1 shl 20)
            while (true) { val n = s.read(buf); if (n < 0) break; md.update(buf, 0, n) }
        }
        return md.digest().joinToString("") { "%02x".format(it) }
    }

    companion object {
        /** The web app's address of what the server stored: a photo or a document (app/server/upload.ts). */
        fun pathOf(body: org.json.JSONObject?): String? {
            body ?: return null
            body.optJSONObject("item")?.let { return "/foto/${it.getLong("id")}" }
            body.optJSONObject("doc")?.let { return "/datei/${it.getLong("id")}" }
            return null
        }
    }
}
