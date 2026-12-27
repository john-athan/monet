package dev.kaleve.monet.data

import android.content.Context
import dev.kaleve.device.TokenVault
import dev.kaleve.monet.core.onByDefault
import dev.kaleve.monet.core.Folder

/** Plain preferences: server, folder switches, conditions. The token is not here. */
class Settings(context: Context) {
    private val app = context.applicationContext
    private val p = context.getSharedPreferences("settings", Context.MODE_PRIVATE)

    val server: String get() = p.getString("server", DEFAULT_SERVER) ?: DEFAULT_SERVER
    val generation: Long get() = p.getLong("generation", 0)
    val pairedAgain: Boolean get() = p.getBoolean("pairedAgain", false)

    /** Read the destination and its credential as a unit, including during an account change. */
    class Connection(val generation: Long, val api: Api, val server: String)
    fun connection(): Connection? = synchronized(pairingLock) {
        TokenVault(app).load()?.let { Connection(generation, Api(server, it), server) }
    }

    fun whileCurrent(expected: Long, block: () -> Unit): Boolean = synchronized(pairingLock) {
        if (generation != expected) return false
        block()
        true
    }

    /** Keep offline archives. Retire authorisations, folder choices and upload receipts together.
     * Clear the old credential before changing server. A crash midway must leave us unpaired. */
    fun changePairing(expected: Long, replacement: String? = null, token: String? = null,
                      choices: Set<String> = emptySet()): Boolean =
        whileCurrent(expected) {
            require((replacement == null) == (token == null))
            val vault = TokenVault(app)
            vault.clear()
            ReplicaPreferences(app).disconnect()
            SqlHashStore(app).reset()
            val editor = p.edit().apply {
                p.all.keys.filter { it.startsWith("folder:") || it.startsWith("f") && it.drop(1).toLongOrNull() != null }.forEach { remove(it) }
                remove("lastBackupAt")
                remove("recheckedAt")
                remove("style")
                remove("device")
                putLong("generation", expected + 1)
                putBoolean("pairedAgain", p.contains("server"))
                putStringSet("automatic", if (p.contains("server")) emptySet() else choices)
                if (replacement != null) putString("server", replacement)
            }
            check(editor.commit())
            if (token != null) vault.save(token)
        }
    var wifiOnly: Boolean
        get() = p.getBoolean("wifiOnly", true)
        set(v) = p.edit().putBoolean("wifiOnly", v).apply()
    var chargingOnly: Boolean
        get() = p.getBoolean("chargingOnly", false)
        set(v) = p.edit().putBoolean("chargingOnly", v).apply()
    /** Key of the paired library's style; the server's word, applied by Styles.of. */
    var style: String
        get() = p.getString("style", "monet") ?: "monet"
        set(v) = p.edit().putString("style", v).apply()
    var lastBackupAt: Long
        get() = p.getLong("lastBackupAt", 0)
        set(v) = p.edit().putLong("lastBackupAt", v).apply()

    /** This phone's number among the account's devices; 0 while unknown. */
    var device: Long
        get() = p.getLong("device", 0)
        set(v) = p.edit().putLong("device", v).apply()

    /** The page opened last speaks with the app, so it carries the switches and the backup screen leads there. */
    var pageHasSwitches: Boolean
        get() = p.getBoolean("pageHasSwitches", false)
        set(v) = p.edit().putBoolean("pageHasSwitches", v).apply()

    /** When the server was last asked again about everything it once had (core/recheck). */
    var recheckedAt: Long
        get() = p.getLong("recheckedAt", 0)
        set(v) = p.edit().putLong("recheckedAt", v).apply()

    /** A folder nobody has switched yet follows [onByDefault]. */
    fun folderOn(bucketId: Long, bucketName: String): Boolean =
        if (p.contains("f$bucketId")) p.getBoolean("f$bucketId", false)
        else onByDefault(bucketName, pairedAgain, p.getStringSet("automatic", null))
    fun setFolder(folder: Folder, on: Boolean) = synchronized(pairingLock) {
        val edit = p.edit().putBoolean("f${folder.id}", on)
        if (on) edit.putString("folder:${folder.id}", folder.name) else edit.remove("folder:${folder.id}")
        edit.apply()
    }
    fun savedFolders() = p.all.mapNotNull { (key,value) ->
        if (key.startsWith("folder:") && value is String) key.drop(7).toLongOrNull()?.let { it to value } else null
    }.toMap()
    fun rememberEnabled(generation: Long, folders: List<Folder>) = whileCurrent(generation) {
        val editor = p.edit()
        for (f in folders) if (f.on && folderOn(f.id, f.name) && p.getString("folder:${f.id}",null) != f.name)
            editor.putString("folder:${f.id}", f.name)
        editor.apply()
    }

    companion object {
        const val DEFAULT_SERVER = "https://monet.kaleve.dev"
        private val pairingLock = Any()
    }
}
