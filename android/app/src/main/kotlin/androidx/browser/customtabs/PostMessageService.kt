// The browser binds exactly this class name (androidx.browser.customtabs.PostMessageService) in the app it carries
// messages for, so this one file keeps the library's package. It is the app's own code.
package androidx.browser.customtabs

import android.app.Service
import android.content.Intent
import android.os.Binder
import android.os.Bundle
import android.os.IBinder
import android.os.Parcel

/**
 * The browser says here that the message channel of the open page is ready, and what the page posts on it
 * (IPostMessageService). Both name the session's callback; this hands them on to it (dev.kaleve.device.WebApp), which
 * lives in the same process. Another app that binds here gets nowhere: only the browser holds that callback.
 */
class PostMessageService : Service() {
    private val binder = object : Binder() {
        override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
            if (code != CHANNEL_READY && code != MESSAGE) return super.onTransact(code, data, reply, flags)
            data.enforceInterface(SERVICE)
            val callback = data.readStrongBinder()
            if (callback != null) {
                if (code == CHANNEL_READY) {
                    val extras = data.readTypedObject(Bundle.CREATOR)
                    hand(callback, ON_MESSAGE_CHANNEL_READY) { it.writeTypedObject(extras, 0) }
                } else {
                    val message = data.readString()
                    val extras = data.readTypedObject(Bundle.CREATOR)
                    hand(callback, ON_POST_MESSAGE) { it.writeString(message); it.writeTypedObject(extras, 0) }
                }
            }
            reply?.writeNoException()
            return true
        }

        private fun hand(callback: IBinder, code: Int, write: (Parcel) -> Unit) {
            val out = Parcel.obtain()
            val answer = Parcel.obtain()
            try {
                out.writeInterfaceToken(CALLBACK)
                write(out)
                callback.transact(code, out, answer, 0)
            } finally {
                out.recycle()
                answer.recycle()
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder = binder

    private companion object {
        const val SERVICE = "android.support.customtabs.IPostMessageService"
        const val CALLBACK = "android.support.customtabs.ICustomTabsCallback"
        const val CHANNEL_READY = 2
        const val MESSAGE = 3
        const val ON_MESSAGE_CHANNEL_READY = 4
        const val ON_POST_MESSAGE = 5
    }
}
