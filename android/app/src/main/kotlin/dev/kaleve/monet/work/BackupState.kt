package dev.kaleve.monet.work

import dev.kaleve.monet.data.Settings
import java.util.concurrent.CopyOnWriteArrayList

/** A value that tells its watchers when it changes, from whichever thread changed it. */
class Live<T>(initial: T) {
    private val watchers = CopyOnWriteArrayList<() -> kotlin.Unit>()

    @Volatile var value: T = initial
        set(v) { if (field != v) { field = v; watchers.forEach { it() } } }

    fun watch(changed: () -> kotlin.Unit): AutoCloseable {
        watchers += changed
        return AutoCloseable { watchers -= changed }
    }
}

/** Process-wide progress the backup publishes and the status screen reads. */
object BackupState {
    data class Progress(val done: Int, val total: Int)
    val running = Live<Progress?>(null)
    /** Set when the server refused our token; the UI returns to pairing. */
    val unauthorized = Live(false)
    fun rejected(settings: Settings, connection: Settings.Connection) {
        settings.whileCurrent(connection.generation) {
            settings.changePairing(connection.generation)
            unauthorized.value = true
        }
    }
}
