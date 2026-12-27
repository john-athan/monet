package dev.kaleve.monet.ui

import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.format.Formatter
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import android.graphics.Typeface
import android.util.Size
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import dev.kaleve.device.isCompleteCode
import dev.kaleve.monet.R
import dev.kaleve.monet.core.*
import dev.kaleve.monet.core.Unit as AgoUnit
import dev.kaleve.monet.data.Media
import dev.kaleve.monet.work.BackupState
import dev.kaleve.monet.work.Scheduler
import java.text.NumberFormat
import java.util.Locale

private val de = Locale.GERMANY
private fun num(n: Int): String = NumberFormat.getIntegerInstance(de).format(n)

/** Small counts are written out like the design does ("zwölf"); larger ones are digits. */
private fun Context.word(n: Int): String {
    val words = resources.getStringArray(R.array.zahlwoerter)
    return if (n in 1..12) words[n - 1] else num(n)
}
private fun cap(s: String) = s.replaceFirstChar { it.uppercase(de) }
private fun Context.plural(id: Int, n: Int, vararg args: Any): String = resources.getQuantityString(id, n, *args)

private fun Context.kinds(photos: Int, videos: Int): String = when {
    photos > 0 && videos > 0 -> getString(R.string.n_fotos_videos, num(photos + videos))
    videos > 0 -> plural(R.plurals.n_videos, videos, num(videos))
    else -> plural(R.plurals.n_fotos, photos, num(photos))
}

/** What the screens hold themselves: it outlives a rebuild of the views, and part of it a recreated activity. */
class Forms(private val model: Model, saved: Bundle?) {
    var server = saved?.getString("server") ?: model.settings.server
    var code = saved?.getString("code") ?: ""
    var camera = saved?.getBoolean("camera") ?: !model.settings.pairedAgain
    var screenshots = saved?.getBoolean("screenshots") ?: false
    var busy = false
    var error: PairError? = null
    var confirmDisconnect = false
    var disconnecting = false
    var includeSingle = false
    /** The window between the system bars and above the keyboard, in dp. */
    var height = 800f

    val short get() = height < 455
    fun compact(ctx: Context) = height < 610 || ctx.resources.configuration.fontScale > 1.25f

    fun save(out: Bundle) {
        out.putString("server", server); out.putString("code", code)
        out.putBoolean("camera", camera); out.putBoolean("screenshots", screenshots)
    }

    /** A new pairing screen starts from scratch. */
    fun reset() {
        server = model.settings.server; code = ""; camera = !model.settings.pairedAgain; screenshots = false
        busy = false; error = null; confirmDisconnect = false; disconnecting = false
    }
}

/** What the screens ask of the activity. */
class Host(
    val changed: () -> kotlin.Unit,
    val requestPermissions: () -> kotlin.Unit,
    val free: () -> kotlin.Unit,
    val openLibrary: () -> kotlin.Unit,
    val openDevices: () -> kotlin.Unit,
)

fun Scope.root(model: Model, forms: Forms, panel: ReplicaPanel, host: Host): View =
    if (model.paired) statusScreen(model, forms, panel, host) else pairScreen(model, forms, panel, host)

/** No server check, pairing, notification or photo permission prompt in this flow. */
fun Scope.recoveryScreen(forms: Forms, panel: ReplicaPanel): View = scrolling(column(14f).apply {
    setPadding(ctx.dp(20), ctx.dp(20), ctx.dp(20), ctx.dp(20))
    addView(header(forms, { "Ohne Server wiederherstellen" }, short = { true }))
    addView(label("Wiederherstellen", 30f, display = true))
    addView(label("Hier findest du nur die Stände, die dieses Telefon vollständig empfangen hat. Zum Öffnen brauchst du die Bildschirmsperre.", color = p.muted))
    addView(with(panel) { view(paired = false, recovery = true) })
})

private fun Scope.scrolling(content: View): ScrollView = ScrollView(ctx).apply {
    defaultFocusHighlightEnabled = false
    id = R.id.scroll
    isFillViewport = false
    addView(content, MATCH, WRAP)
}

private fun Scope.header(forms: Forms, status: () -> String?, pairing: Boolean = false, short: () -> Boolean = { forms.short }): View {
    val words = column().apply { setPadding(ctx.dp(18), ctx.dp(14), ctx.dp(18), ctx.dp(14)) }
    words.addView(label(style.brand, if (pairing) 39f else 32f, WHITE, display = true, lineHeight = 1.14f))
    words.addView(live(text(14f, WHITE, MEDIUM)) { status() })
    val painting = ImageView(ctx).apply {
        setImageResource(style.painting)
        scaleType = ImageView.ScaleType.CENTER_CROP
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    val veil = View(ctx).apply {
        background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
            intArrayOf(0, 0x3B000000, 0xB8000000.toInt()))
    }
    val box = Painting(ctx, painting, veil, words,
        ratio = if (pairing || ctx.resources.configuration.fontScale > 1.25f) 2.08f else 3.12f) {
        ctx.dp(if (short()) 104 else if (pairing) 222 else 156)
    }
    box.background = rounded(16f, p.ink)
    box.clipToOutline = true
    var last: Boolean? = null
    bind { val s = short(); if (s != last) { last = s; box.requestLayout() } }
    return box
}

/** The painting, a veil for the words and the words at the bottom; as high as the ratio says, up to a limit. */
private class Painting(ctx: Context, val image: View, val veil: View, val words: View, val ratio: Float, val max: () -> Int) : ViewGroup(ctx) {
    init { addView(image); addView(veil); addView(words) }

    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val w = MeasureSpec.getSize(widthSpec)
        words.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.AT_MOST), MeasureSpec.UNSPECIFIED)
        val h = maxOf(minOf(kotlin.math.round(w / ratio).toInt(), max()), words.measuredHeight)
        for (v in listOf(image, veil)) v.measure(MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY))
        setMeasuredDimension(w, h)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        image.layout(0, 0, r - l, b - t)
        veil.layout(0, 0, r - l, b - t)
        words.layout(0, b - t - words.measuredHeight, words.measuredWidth, b - t)
    }
}

private fun Scope.pairScreen(model: Model, forms: Forms, panel: ReplicaPanel, host: Host): View {
    val content = column(19f).apply { setPadding(ctx.dp(18), ctx.dp(16), ctx.dp(18), ctx.dp(16)) }
    val scroll = scrolling(content)
    content.addView(header(forms, { null }, pairing = true))
    content.addView(column(10f).apply {
        setPadding(ctx.dp(2), 0, ctx.dp(2), 0)
        addView(dabTitle { ctx.getString(R.string.pair_title) }, WRAP, WRAP)
        addView(label(ctx.getString(R.string.pair_hint), color = p.muted))
        if (model.settings.pairedAgain) addView(label("Nach dem Verbinden wählst du neu, welche Dateien und Fotoordner du sichern möchtest.", 14f, p.muted))
    })
    if (!model.settings.pairedAgain) content.addView(column(6f).apply {
        addView(label("Automatisch in der Mediathek sichern", 17f, weight = SEMIBOLD))
        addView(label("Dein Haushalt kann diese Fotos und Videos sehen. Private Dateien wählst du später separat aus.", 14f, p.muted))
        addView(card().apply {
            addView(switchRow(ctx.getString(R.string.kamera), null, { forms.camera }, true) { if (!forms.busy) { forms.camera = it; host.changed() } })
            addView(switchRow("Screenshots", null, { forms.screenshots }, false) { if (!forms.busy) { forms.screenshots = it; host.changed() } })
        })
    })
    var codeFocused = false
    val toEnd = { if (codeFocused) scroll.post { scroll.scrollTo(0, content.height) }; kotlin.Unit }
    content.addView(field(ctx.getString(R.string.pair_server), forms.server, Keyboard.URL, Keyboard.NEXT, enabled = { !forms.busy }) {
        if (forms.server != it) { forms.server = it; forms.error = null; host.changed() }
    })
    content.addView(field(ctx.getString(R.string.pair_code), forms.code, Keyboard.CODE, Keyboard.ASCII_DONE, code = true,
        enabled = { !forms.busy }, focus = { codeFocused = it; toEnd() }) {
        if (forms.code != it) { forms.code = it; forms.error = null; host.changed() }
    })
    // the keyboard takes room: keep the code and the button above it
    scroll.addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom -> if (bottom - top < oldBottom - oldTop) toEnd() }
    content.addView(live(text(14f, p.ink, MEDIUM)) {
        forms.error?.let {
            ctx.getString(when (it) {
                PairError.Code -> R.string.pair_err_code; PairError.Server -> R.string.pair_err_server
                PairError.Network -> R.string.pair_err_network; PairError.Rate -> R.string.pair_err_rate
            })
        }
    })
    content.addView(pill({ ctx.getString(if (forms.busy) R.string.pair_busy else R.string.pair_go) },
        enabled = { forms.server.isNotBlank() && isCompleteCode(forms.code) && !forms.busy }) {
        forms.busy = true; forms.error = null
        val choices = buildSet {
            if (forms.camera) add("Camera")
            if (forms.screenshots) add("Screenshots")
        }
        host.changed()
        model.pair(forms.server, forms.code, choices) { forms.error = it; forms.busy = false; host.changed() }
    })
    content.addView(with(panel) { view(paired = false) })
    return scroll
}

private fun Scope.statusScreen(model: Model, forms: Forms, panel: ReplicaPanel, host: Host): View {
    val running = { BackupState.running.value }
    val content = column(16f).apply { setPadding(ctx.dp(16), ctx.dp(14), ctx.dp(16), ctx.dp(14)) }
    content.addView(header(forms, {
        when (model.connected) {
            true -> ctx.getString(R.string.verbunden); false -> ctx.getString(R.string.nicht_erreichbar); null -> null
        }
    }))
    content.addView(column(8f).apply {
        setPadding(ctx.dp(4), 0, ctx.dp(4), 0)
        addView(dabTitle {
            val s = model.status
            val r = running()
            when {
                r != null -> ctx.getString(R.string.sichert_von_titel, num(r.done), num(r.total))
                s.pending > 0 -> ctx.plural(R.plurals.noch_offen, s.pending, num(s.pending))
                !model.hasAccess || model.partial || s.folders.none { it.on } -> ctx.getString(R.string.channel_name)
                else -> ctx.getString(R.string.alles_gesichert)
            }
        }, WRAP, WRAP)
        addView(live(text(color = p.muted)) {
            val s = model.status
            if (model.hasAccess && s.folders.isNotEmpty() && s.folders.none { it.on })
                "Wähle die Fotoordner, die du auf diesem Server sichern möchtest."
            else ctx.subtitle(model.lastBackupAt, System.currentTimeMillis(), s)
        })
        addView(link(ctx.getString(R.string.fotos_ansehen)) { host.openLibrary() }, WRAP, WRAP)
    })

    content.addView(slot(key = { Triple(model.hasAccess, model.partial, model.blocked) }) { box, (access, partial, blocked) ->
        if (!access || partial) box.addView(card().apply {
            addView(column(8f).apply {
                setPadding(ctx.dp(14), ctx.dp(14), ctx.dp(14), ctx.dp(14))
                addView(label(ctx.getString(if (partial) R.string.zugriff_teil_titel else R.string.zugriff_titel), weight = SEMIBOLD))
                addView(label(ctx.getString(if (partial) R.string.zugriff_teil_text else R.string.zugriff_text), 14f, p.muted))
                addView(link(ctx.getString(when {
                    blocked -> R.string.zugriff_einstellungen
                    partial -> R.string.zugriff_alle
                    else -> R.string.zugriff_knopf
                }), 14f) { host.requestPermissions() }, WRAP, WRAP)
            })
        })
    })

    content.addView(slot(key = { model.status.pending > 0 }) { box, any -> if (any) box.addView(queueCard(model)) })
    content.addView(with(panel) { view(paired = true) })

    // One place for the switches: the page Geräte, once it has shown that it can move them (OpenPage). Until then, and
    // where the page cannot be reached, they are here.
    content.addView(slot(16f, key = { model.onPage }) { box, onPage ->
        if (onPage) {
            box.addView(card().apply {
                addView(column(4f).apply {
                    setPadding(ctx.dp(16), ctx.dp(14), ctx.dp(16), ctx.dp(6))
                    addView(label(ctx.getString(R.string.ordner_titel), 22f, display = true, lineHeight = 1.2f))
                    addView(live(text(14f, p.muted)) { model.status.folders.filter { it.on }.joinToString { if (it.name == "Camera") ctx.getString(R.string.kamera) else it.name }.ifEmpty { ctx.getString(R.string.ordner_keine) } })
                    addView(link(ctx.getString(R.string.ordner_waehlen)) { host.openDevices() }, WRAP, WRAP)
                })
            })
            return@slot
        }
        box.addView(column(6f).apply {
            addView(label(ctx.getString(R.string.ordner_titel), 22f, display = true, lineHeight = 1.2f).apply {
                setPadding(ctx.dp(4), ctx.dp(6), ctx.dp(4), 0)
            })
            addView(card().apply {
                // rows are only made again for other folders, so a switch keeps the focus while its count changes
                addView(slot(key = { model.status.folders.map { it.copy(on = false) } }) { box, folders ->
                    folders.forEachIndexed { i, f ->
                        fun now() = model.status.folders.firstOrNull { it.id == f.id } ?: f
                        val title = if (f.name == "Camera") ctx.getString(R.string.kamera) else f.name
                        fun count(on: Boolean): String =
                            if (f.photos + f.videos == 0) "Zurzeit keine sichtbaren Fotos oder Videos"
                            else if (on) ctx.kinds(f.photos, f.videos)
                            else (if (f.videos == 0) ctx.plural(R.plurals.n_bilder, f.photos, num(f.photos)) else ctx.kinds(f.photos, f.videos)) + ctx.getString(R.string.nicht_gesichert)
                        val line = switchRow(title, count(now().on), { now().on }, i == 0) { model.setFolder(f, it) } as ViewGroup
                        val sub = (line.getChildAt(0) as ViewGroup).getChildAt(1) as android.widget.TextView
                        bind { sub.say(count(now().on)) }
                        box.addView(line)
                    }
                    if (folders.isEmpty()) box.addView(label(ctx.getString(R.string.keine_ordner), 14f, p.muted).apply {
                        setPadding(ctx.dp(16), ctx.dp(16), ctx.dp(16), ctx.dp(16))
                    })
                })
            })
        })

        box.addView(card().apply {
            addView(switchRow(ctx.getString(R.string.nur_wlan), null, { model.wifiOnly }, true) { model.setWifi(it) })
            addView(switchRow(ctx.getString(R.string.nur_laden), null, { model.chargingOnly }, false) { model.setCharging(it) })
        })
    })
    content.addView(disconnectCard(model, forms, host))
    val inside = freeCard(model, host)
    content.addView(inside)

    // Keep the action in reach on tall screens. In landscape or with large text it scrolls with the other settings.
    val below = LinearLayout(ctx).apply {
        setPadding(ctx.dp(16), ctx.dp(8), ctx.dp(16), ctx.dp(14))
        addView(freeCard(model, host), MATCH, WRAP)
    }
    bind {
        val compact = forms.compact(ctx)
        inside.visibility = if (compact) View.VISIBLE else View.GONE
        below.visibility = if (compact) View.GONE else View.VISIBLE
    }
    return column().apply {
        addView(scrolling(content), LinearLayout.LayoutParams(MATCH, 0, 1f))
        addView(below, MATCH, WRAP)
    }
}

private fun Scope.disconnectCard(model: Model, forms: Forms, host: Host): View = card().apply {
    addView(column(8f).apply {
        setPadding(ctx.dp(16), ctx.dp(16), ctx.dp(16), ctx.dp(16))
        addView(live(text(color = p.muted)) { model.settings.server })
        addView(slot(8f, key = { forms.confirmDisconnect }) { box, confirm ->
            if (!confirm) return@slot
            box.addView(label("Dieses Telefon trennen?", 18f, weight = SEMIBOLD))
            box.addView(label("Sicherungen auf dem Telefon bleiben erhalten. Die Übertragung endet und die Ordnerauswahl wird gelöscht. Beim nächsten Verbinden wählst du neu."))
            box.addView(label("Wenn du den Server noch erreichst, entferne das Telefon dort auch unter Geräte und melde dich im Browser ab.", 14f, p.muted))
            box.addView(pill({ "Verbindung trennen" }, enabled = { !forms.disconnecting && !model.freeing }) {
                forms.disconnecting = true
                host.changed()
                model.unpair()
            })
        })
        val toggle = link("Dieses Telefon trennen") {
            if (!forms.disconnecting && !model.freeing) { forms.confirmDisconnect = !forms.confirmDisconnect; host.changed() }
        }
        bind {
            toggle.say(if (forms.confirmDisconnect) "Abbrechen" else "Dieses Telefon trennen")
            toggle.isEnabled = !forms.disconnecting && !model.freeing
        }
        addView(toggle, WRAP, WRAP)
    })
}

private fun Scope.freeCard(model: Model, host: Host): View = card(fill = p.waterSoft, bordered = false).apply {
    addView(column(12f).apply {
        setPadding(ctx.dp(16), ctx.dp(16), ctx.dp(16), ctx.dp(16))
        val words = text(color = p.ink, lineHeight = 1.4f)
        bind {
            val s = model.status
            val msg = model.message
            val checking = model.progress
            words.say(when {
                checking != null -> "Originale auf Telefon und Server prüfen · ${checking.first} von ${checking.second}"
                msg != null -> ctx.getString(msg)
                s.freeCount > 0 -> {
                    val bold = ctx.kinds(s.freePhotos, s.freeVideos)
                    val full = ctx.plural(R.plurals.frei_text, s.freeCount, bold, Formatter.formatFileSize(ctx, s.freeBytes))
                    SpannableStringBuilder(full).apply {
                        val at = full.indexOf(bold)
                        if (at >= 0) setSpan(TypefaceSpan(Typeface.create(Typeface.DEFAULT, SEMIBOLD, false)), at, at + bold.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    }
                }
                else -> ctx.getString(R.string.frei_leer)
            })
        }
        addView(words)
        addView(pill({ if (model.progress != null) "Prüfung abbrechen" else ctx.getString(R.string.platz_freigeben) },
            enabled = { model.progress != null || model.status.freeCount > 0 && !model.freeing }) { model.message = null; host.free() })
    })
}

/** The review before anything is deleted, shown in a dialog of its own. */
fun Scope.photoReview(model: Model, forms: Forms, check: CheckedPhotos, changed: () -> kotlin.Unit, proceed: (Boolean) -> kotlin.Unit): View {
    val result = check.review
    val single = result.files.size - result.secondary.size
    fun chosen() = result.selected(forms.includeSingle)
    return card().apply {
        val content = column(12f).apply {
            setPadding(ctx.dp(18), ctx.dp(18), ctx.dp(18), ctx.dp(18))
            addView(label("Platz freigeben", 25f, display = true))
            addView(label("Geprüft auf diesem Telefon und auf ${model.settings.server}", 14f, p.muted))
            addView(label("Identische Originale · ${num(result.files.size)} von ${num(result.examined)} geprüft", 16f))
            addView(label("Auf einem Mac in den letzten 30 Tagen bestätigt · ${num(result.secondary.size)}"))
            if (single > 0) {
                addView(label("Ohne aktuelle Mac-Bestätigung · ${num(single)}. Nach dem Löschen bleibt womöglich nur die Kopie auf dem Server.", weight = SEMIBOLD))
                addView(switchRow("Auch diese auswählen", null, { forms.includeSingle }, true) { forms.includeSingle = it; changed() })
            }
            addView(label("Kopien auf Android zählen hier nicht mit. Es könnte dasselbe Telefon sein.", 14f, p.muted))
            addView(label("Monet prüft die Auswahl erneut. Android fragt vor dem Löschen auf diesem Telefon noch einmal nach.", 14f, p.muted))
            addView(pill({ "Weiter · ${chosen().size} · ${Formatter.formatFileSize(ctx, chosen().sumOf { it.size })}" },
                enabled = { chosen().isNotEmpty() }) { proceed(forms.includeSingle) })
            addView(link("Abbrechen") { model.cancelReview() }, WRAP, WRAP)
        }
        addView(ScrollView(ctx).apply { addView(content, MATCH, WRAP) }, MATCH, WRAP)
    }
}

private fun Context.subtitle(last: Long, now: Long, s: Status): String {
    val a = ago(last, now)
    val head = when (a.unit) {
        AgoUnit.Never -> return getString(R.string.noch_nie)
        AgoUnit.Now -> getString(R.string.zuletzt_jetzt)
        AgoUnit.Minutes -> plural(R.plurals.zuletzt_min, a.n, word(a.n))
        AgoUnit.Hours -> plural(R.plurals.zuletzt_std, a.n, word(a.n))
        AgoUnit.Days -> plural(R.plurals.zuletzt_tage, a.n, word(a.n))
    }
    val fotos = if (s.todayPhotos > 0) plural(R.plurals.heute_fotos, s.todayPhotos, word(s.todayPhotos)) else null
    val videos = if (s.todayVideos > 0) plural(R.plurals.heute_videos, s.todayVideos, word(s.todayVideos)) else null
    val today = when {
        fotos != null && videos != null -> getString(R.string.heute_beides, fotos, videos)
        fotos != null -> getString(R.string.heute_eins, fotos)
        videos != null -> getString(R.string.heute_eins, videos)
        else -> getString(R.string.heute_nichts)
    }
    return "$head $today"
}

private fun Scope.queueCard(model: Model): View = card().apply {
    addView(row(12f).apply {
        gravity = Gravity.CENTER_VERTICAL
        setPadding(ctx.dp(14), ctx.dp(12), ctx.dp(14), ctx.dp(12))
        addView(slot(key = { model.status.waiting.map { it.id } }) { box, _ ->
            box.orientation = LinearLayout.HORIZONTAL
            model.status.waiting.take(3).forEachIndexed { i, l ->
                box.addView(thumb(l), LinearLayout.LayoutParams(ctx.dp(40), ctx.dp(40)).apply { if (i > 0) marginStart = -ctx.dp(10) })
            }
        }, WRAP, WRAP)
        val words = column()
        val said = text(weight = SEMIBOLD, lineHeight = 1.3f)
        bind {
            val s = model.status
            val n = ctx.word(s.pending)
            said.say(when {
                BackupState.running.value != null -> ctx.getString(R.string.queue_laeuft)
                model.wifiOnly && !s.unmetered -> ctx.plural(R.plurals.warten_wlan, s.pending, cap(n))
                model.chargingOnly && !s.charging -> ctx.plural(R.plurals.warten_strom, s.pending, cap(n))
                else -> ctx.plural(R.plurals.warten_sonst, s.pending, cap(n))
            })
        }
        words.addView(said)
        val mobile = link(ctx.getString(R.string.jetzt_mobil), 14f, padding = 10f, lineHeight = 1.3f) { Scheduler.sendOverMobile(ctx.applicationContext) }
        bind { mobile.visibility = if (model.wifiOnly || model.chargingOnly) View.VISIBLE else View.GONE }
        words.addView(mobile, WRAP, WRAP)
        addView(words, LinearLayout.LayoutParams(0, WRAP, 1f))
    })
}

private fun Scope.thumb(l: Local): View {
    val view = ImageView(ctx).apply {
        scaleType = ImageView.ScaleType.CENTER_CROP
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        background = rounded(8f, p.surface3)
        clipToOutline = true
        foreground = rounded(8f, 0, p.surface, 2f)
    }
    Bg.load({ try { ctx.contentResolver.loadThumbnail(Media.uriOf(l), Size(120, 120), null) } catch (_: Exception) { null } }) { view.setImageBitmap(it) }
    return view
}
