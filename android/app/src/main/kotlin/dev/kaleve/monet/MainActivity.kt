package dev.kaleve.monet

import android.Manifest
import android.app.Activity
import android.app.Dialog
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ScrollView
import dev.kaleve.monet.core.Light
import dev.kaleve.monet.core.lightFor
import dev.kaleve.monet.ui.*
import dev.kaleve.monet.work.BackupState
import dev.kaleve.monet.work.Scheduler
import java.util.Calendar

/**
 * The backup screens: pairing, status, private copies. Everything on them follows [Model]: a change marks the screen
 * stale and the next turn of the main loop renders it. The views are only made anew when what is on screen, the style
 * or the light changes.
 */
class MainActivity : Activity() {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var model: Model
    private lateinit var forms: Forms
    private lateinit var panel: ReplicaPanel
    private lateinit var frame: Centered
    private var recovery = false
    /** Debug builds only: `--es light mittag` pins the light for screenshots. */
    private var forced: Light? = null

    private var scope: Scope? = null
    private var shown: Any? = null
    private var dialog: Dialog? = null
    private var dialogScope: Scope? = null
    private var dialogFor: CheckedPhotos? = null

    private var stale = false
    private var resumed = false
    private var resumes = 0
    private var checked: Any? = null
    private var asked: Any? = null
    private var counted: Any? = null
    private var freeIds = longArrayOf()
    private val observers = ArrayList<AutoCloseable>()

    /** The light changes with the hour, and "vor vier Minuten" with the minute. */
    private val tick = object : Runnable {
        override fun run() {
            invalidate()
            main.postDelayed(this, 20_000 - System.currentTimeMillis() % 20_000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setDecorFitsSystemWindows(false)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        recovery = intent.action == RESTORE
        if (recovery) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        model = Model(applicationContext, ::invalidate)
        forms = Forms(model, savedInstanceState)
        panel = ReplicaPanel(this, recovery, savedInstanceState, ::invalidate)
        freeIds = savedInstanceState?.getLongArray("freeIds") ?: longArrayOf()
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0)
            forced = intent.getStringExtra("light")?.let { n -> Light.entries.firstOrNull { it.name.equals(n, true) } }

        frame = Centered(this, dp(584))
        frame.isFocusableInTouchMode = true  // so a text field only gets the focus, and the keyboard, when tapped
        frame.defaultFocusHighlightEnabled = false  // else the whole screen turns grey after any key
        frame.setOnApplyWindowInsetsListener { v, insets ->
            val b = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
            v.setPadding(b.left, b.top, b.right, b.bottom)
            WindowInsets.CONSUMED
        }
        frame.addOnLayoutChangeListener { v, _, top, _, bottom, _, _, _, _ ->
            val height = (bottom - top - v.paddingTop - v.paddingBottom) / resources.displayMetrics.density
            if (height != forms.height) { forms.height = height; invalidate() }
        }
        setContentView(frame)
        observers += BackupState.running.watch { main.post(::invalidate) }
        observers += BackupState.unauthorized.watch { main.post(::invalidate) }
        render()
        if (savedInstanceState == null) follow(intent)
    }

    /** The page Geräte leads to one thing on this screen (app/docs/phone.md). */
    private fun follow(link: Intent) {
        if (recovery || !model.paired) return
        when (link.data?.path) {
            "/ordner" -> panel.choose(file = false)
            "/datei" -> panel.choose(file = true)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // restoring is a screen of its own: it starts afresh
        if ((intent.action == RESTORE) != recovery) { finish(); startActivity(intent); return }
        setIntent(intent)
        follow(intent)
    }

    private fun invalidate() {
        if (stale) return
        stale = true
        main.post { stale = false; if (!isDestroyed) render() }
    }

    private fun render() {
        if (BackupState.unauthorized.value) model.paired = false
        val light = forced ?: lightFor(Calendar.getInstance().get(Calendar.HOUR_OF_DAY),
            resources.configuration.isNightModeActive)
        val p = model.style.palette(light)
        val config = resources.configuration
        val key = listOf(recovery, model.paired, model.style.key, light, config.fontScale, config.densityDpi)
        if (key != shown) rebuild(key, p) else scope?.render()
        review(p)
        if (!recovery) follow()
    }

    private fun rebuild(key: Any, p: Palette) {
        val before = frame.findViewById<ScrollView>(R.id.scroll)
        val at = before?.scrollY ?: 0
        val samePage = (shown as? List<*>)?.take(2) == (key as List<*>).take(2)
        if (!samePage) forms.reset()
        shown = key
        window.setBackgroundDrawable(ColorDrawable(p.ground))
        val bars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
        window.insetsController?.setSystemBarsAppearance(if (p.dark) 0 else bars, bars)
        val s = Scope(this, p, model.style)
        scope = s
        val host = Host(::invalidate, ::askPermissions, ::free, { BrowseActivity.start(this) }, { BrowseActivity.start(this, devices = true) })
        val view = if (recovery) s.recoveryScreen(forms, panel) else s.root(model, forms, panel, host)
        frame.removeAllViews()
        frame.addView(view, FrameLayout.LayoutParams(MATCH, MATCH))
        if (samePage && at > 0) view.post { frame.findViewById<ScrollView>(R.id.scroll)?.scrollTo(0, at) }
        frame.requestApplyInsets()
    }

    /** What has to happen when something on screen turns out different. */
    private fun follow() {
        // Pairing leaves the pair screen at once, so the folders and the connection are asked for from here.
        val check = model.paired to resumes
        if (check != checked) { checked = check; if (resumes > 0 && model.paired) model.checkServer() }
        val access = model.paired to model.hasAccess
        if (access != asked) { asked = access; if (model.paired && !model.hasAccess && !model.settings.pairedAgain) askPermissions() }
        // The numbers move while a run is going and once more when it ends.
        val progress = BackupState.running.value
        val count = listOf(model.paired, resumes, model.folderRevision, progress == null, progress?.done?.div(10))
        if (count != counted) { counted = count; model.refresh() }
    }

    private fun free() {
        if (model.progress == null) model.checkPhotos() else model.cancelReview()
    }

    private fun review(p: Palette) {
        val check = model.review?.takeIf { model.paired && !recovery }
        if (check === dialogFor) { dialogScope?.render(); return }
        dialog?.setOnCancelListener(null)
        dialog?.dismiss()
        dialog = null
        dialogScope = null
        dialogFor = check
        if (check == null) return
        forms.includeSingle = false
        val s = Scope(this, p, model.style)
        dialogScope = s
        dialog = Dialog(this).apply {
            requestWindowFeature(Window.FEATURE_NO_TITLE)
            setContentView(s.photoReview(model, forms, check, ::invalidate) { all ->
                model.checkPhotos(check, all) { request ->
                    if (!resumed) return@checkPhotos
                    freeIds = request.ids.toLongArray()
                    startIntentSenderForResult(request.request.intentSender, DELETE, null, 0, 0, 0)
                    model.freeing = true
                }
            })
            window?.setBackgroundDrawable(ColorDrawable(0))
            setOnCancelListener { model.cancelReview() }
            show()
            window?.setLayout(dp(320).coerceAtMost(resources.displayMetrics.widthPixels - dp(48)), ViewGroup.LayoutParams.WRAP_CONTENT)
        }
        main.postDelayed({ model.expireReview(check) }, (check.expires - android.os.SystemClock.elapsedRealtime()).coerceAtLeast(0))
    }

    private fun askPermissions() {
        if (model.blocked) startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        else requestPermissions(arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO,
            Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
            Manifest.permission.ACCESS_MEDIA_LOCATION, Manifest.permission.POST_NOTIFICATIONS), PERMISSIONS)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        if (requestCode != PERMISSIONS) return
        model.refresh {
            // Denied and no rationale any more: Android will not show the dialog again.
            if (!model.hasAccess && !shouldShowRequestPermissionRationale(Manifest.permission.READ_MEDIA_IMAGES)) model.blocked = true
            if (model.hasAccess && model.paired) Scheduler.kick(applicationContext)
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == DELETE) {
            model.freeing = false
            if (resultCode == RESULT_OK) model.finishFree(freeIds.toList())
        } else panel.onResult(requestCode, resultCode, data)
    }

    override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
        super.onConfigurationChanged(newConfig)
        invalidate()
    }

    override fun onStart() {
        super.onStart()
        main.post(tick)
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        resumes++
        panel.reread()
        invalidate()
    }

    override fun onPause() {
        resumed = false
        model.cancelReview()
        super.onPause()
    }

    override fun onStop() {
        main.removeCallbacks(tick)
        OpenPage.changed()  // back to the page: it shows what was changed here
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        forms.save(outState)
        panel.save(outState)
        outState.putLongArray("freeIds", freeIds)
    }

    override fun onDestroy() {
        observers.forEach { it.close() }
        main.removeCallbacksAndMessages(null)
        dialog?.setOnCancelListener(null)
        dialog?.dismiss()
        panel.close()
        super.onDestroy()
    }

    private companion object {
        const val PERMISSIONS = 1
        const val DELETE = 2
        const val RESTORE = "dev.kaleve.monet.RESTORE"
    }
}
