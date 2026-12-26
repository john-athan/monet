package dev.kaleve.monet.ui

import android.os.Handler
import android.os.Looper
import java.util.concurrent.Executors

/** Blocking work off the main thread, the answer back on it. */
object Bg {
    private val pool = Executors.newCachedThreadPool()
    private val main = Handler(Looper.getMainLooper())

    fun <T> load(work: () -> T, then: (T) -> kotlin.Unit) {
        pool.execute {
            val result = work()
            main.post { then(result) }
        }
    }
}
