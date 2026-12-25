package dev.kaleve.monet.core

/** Why photos are not backed up yet, in the words of the page (app/client/lib/waiting.ts). */
fun whyWaiting(running: Boolean, wifiOnly: Boolean, unmetered: Boolean, chargingOnly: Boolean, charging: Boolean): String = when {
    running -> "running"
    wifiOnly && !unmetered -> "wifi"
    chargingOnly && !charging -> "power"
    else -> ""
}

/** When it was taken; MediaStore leaves that out for pictures other apps saved. */
val Local.shownMs: Long get() = if (takenMs > 0) takenMs else modified * 1000

/** One edit of one picture: an edited photo needs a new preview. */
val Local.version: String get() = "$id-$size-$modified"

fun newest(waiting: List<Local>, n: Int): List<Local> = waiting.sortedByDescending { it.shownMs }.take(n)
