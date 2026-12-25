package dev.kaleve.monet.work

import dev.kaleve.monet.data.Settings
import kotlinx.coroutines.flow.MutableStateFlow

/** Process-wide progress the worker publishes and the status screen reads. */
object BackupState {
    data class Progress(val done: Int, val total: Int)
    val running = MutableStateFlow<Progress?>(null)
    /** Set when the server refused our token; the UI returns to pairing. */
    val unauthorized = MutableStateFlow(false)
    fun rejected(settings: Settings, connection: Settings.Connection) {
        settings.whileCurrent(connection.generation) {
            settings.changePairing(connection.generation)
            unauthorized.value = true
        }
    }
}
