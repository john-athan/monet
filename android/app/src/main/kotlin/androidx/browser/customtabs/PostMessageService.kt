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
 * The browser says here that the message channel of the open page is ready (IPostMessageService), naming the session's
 * callback; this hands it on to that callback (dev.kaleve.device.WebApp), which lives in the same process. The page
 * only listens, so what it might send itself is dropped.
 */
class PostMessageService : Service() {
    private val binder = object : Binder() {
        override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
            if (code != CHANNEL_READY && code != MESSAGE) return super.onTransact(code, data, reply, flags)
            data.enforceInterface(SERVICE)
            val callback = data.readStrongBinder()
            if (code == CHANNEL_READY && callback != null) ready(callback, data.readTypedObject(Bundle.CREATOR))
            reply?.writeNoException()
            return true
        }

        private fun ready(callback: IBinder, extras: Bundle?) {
            val out = Parcel.obtain()
            val answer = Parcel.obtain()
            try {
                out.writeInterfaceToken(CALLBACK)
                out.writeTypedObject(extras, 0)
                callback.transact(ON_MESSAGE_CHANNEL_READY, out, answer, 0)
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
    }
}
