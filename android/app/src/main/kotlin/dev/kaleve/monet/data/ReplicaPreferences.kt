package dev.kaleve.monet.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.edit
import androidx.core.net.toUri
import java.io.File
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject

data class PhoneSource(val id: String, val name: String, val uri: String, val tree: Boolean)

class ReplicaPreferences(private val ctx: Context) {
    private val store = ctx.getSharedPreferences("private-replicas",Context.MODE_PRIVATE)
    val root = File(ctx.noBackupFilesDir,"replicas")
    val revision: Long get() = store.getLong("revision",0L)
    var enabled: Boolean
        get() = store.getBoolean("enabled",false)
        set(value) = synchronized(store) {
            store.edit { putBoolean("enabled",value); putLong("revision",revision+1) }
        }
    var budget: Int
        get() = store.getInt("budget",2)
        set(value) { store.edit { putInt("budget",value) } }
    var report: String
        get() = store.getString("report","").orEmpty()
        set(value) { store.edit { putString("report",value) } }
    var sources: List<PhoneSource>
        get() = JSONArray(store.getString("sources","[]")).objects().map {
            PhoneSource(it.getString("id"),it.getString("name"),it.getString("uri"),it.getBoolean("tree"))
        }
        private set(value) {
            val a = JSONArray()
            value.forEach {
                a.put(JSONObject().put("id",it.id).put("name",it.name).put("uri",it.uri).put("tree",it.tree))
            }
            store.edit { putString("sources",a.toString()); putLong("revision",revision+1) }
        }

    fun add(uri: Uri, tree: Boolean, reviewed: String, expectedRevision: Long, server: String) {
        val name = ReplicaTrees(ctx.contentResolver).name(uri,tree)
        synchronized(store) {
            check(name == reviewed && expectedRevision == revision && Settings(ctx).server == server && enabled)
            ctx.contentResolver.takePersistableUriPermission(uri,Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (sources.any { it.uri == uri.toString() }) return
            sources = sources + PhoneSource(UUID.randomUUID().toString(),name,uri.toString(),tree)
        }
    }

    fun remove(source: PhoneSource) = synchronized(store) {
        sources = sources.filterNot { it.id == source.id }
        try { ctx.contentResolver.releasePersistableUriPermission(source.uri.toUri(),Intent.FLAG_GRANT_READ_URI_PERMISSION) }
        catch (_: SecurityException) { /* already revoked */ }
    }

    /** Pairing a different server or account must never publish the previous account's selections. */
    fun disconnect() = synchronized(store) {
        enabled = false
        sources.forEach(::remove)
        report = ""
    }
}
