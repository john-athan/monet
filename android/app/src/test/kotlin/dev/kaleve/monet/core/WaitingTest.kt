package dev.kaleve.monet.core

import org.junit.Assert.*
import org.junit.Test

class WaitingTest {
    private fun local(id: Long, taken: Long, modified: Long = 5) = Local(id, 10, modified, false, 1, "Camera", "IMG_$id.jpg", taken)

    @Test fun aRunningBackupIsTheAnswerBeforeAnySwitch() {
        assertEquals("running", whyWaiting(running = true, wifiOnly = true, unmetered = false, chargingOnly = true, charging = false))
        assertEquals("wifi", whyWaiting(running = false, wifiOnly = true, unmetered = false, chargingOnly = true, charging = false))
        assertEquals("power", whyWaiting(running = false, wifiOnly = true, unmetered = true, chargingOnly = true, charging = false))
        assertEquals("", whyWaiting(running = false, wifiOnly = false, unmetered = false, chargingOnly = false, charging = false))
    }

    @Test fun picturesWithoutACaptureDateSortByTheirFileDate() {
        assertEquals(listOf(2L, 3L), newest(listOf(local(1, 1_000), local(2, 0, modified = 9), local(3, 8_000)), 2).map { it.id })
        assertNotEquals(local(1, 1, modified = 5).version, local(1, 1, modified = 6).version)
    }
}
