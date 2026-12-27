package dev.kaleve.monet.ui

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.net.Uri
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.format.Formatter
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import dev.kaleve.monet.core.PrivateReview
import dev.kaleve.monet.core.ReplicaDisk
import dev.kaleve.monet.core.ReviewLimit
import dev.kaleve.monet.core.checkLocal
import dev.kaleve.monet.core.forRecovery
import dev.kaleve.monet.data.*
import dev.kaleve.monet.work.ReplicaTask
import java.text.DateFormat
import java.util.Date
import java.util.concurrent.CancellationException

private data class ProposedSource(val uri: Uri, val tree: Boolean, val review: PrivateReview,
                                  val server: String, val revision: Long)

/** What a finished walk over a proposed source waits for; cancelled when the user goes elsewhere. */
private class Walk { @Volatile var cancelled = false }

/**
 * Private files: choose sources, keep copies on this phone, restore them without the server. Also reachable from the
 * unpaired screen when the home server is gone. Holds its own state, so it survives a rebuild of the views.
 */
class ReplicaPanel(private val activity: Activity, private val recovery: Boolean, saved: Bundle?, private val changed: () -> kotlin.Unit) {
    private val context = activity.applicationContext
    private val prefs = ReplicaPreferences(context)
    private val main = Handler(Looper.getMainLooper())

    private var expanded = saved?.getBoolean("expanded") ?: recovery
    private var enabled = prefs.enabled
    private var budget = prefs.budget
    private var report = prefs.report
    private var sources = prefs.sources
    private var message = ""
    private var points = emptyList<SavedPoint>()
    private var used = -1L
    private var unreadable = 0
    private var selected = saved?.getString("selected") ?: ""
    private var preview = ""
    private var only: String? = null
    private var browsing = false
    private var resultText = ""
    private var until = 0L
    private var prompt: CancellationSignal? = null
    private var pending: ProposedSource? = null
    private var walking: Walk? = null
    private var saving = false
    private var restoring = false
    private var loading = false

    private var protecting = false
    private var loadedFor: String? = null
    private var polling = false
    private var backRegistered = false
    private val back = OnBackInvokedCallback {
        if (preview.isNotEmpty()) { if (browsing) { browsing = false; changed() } else closePreview() }
        else cancelReview()
    }
    private val lock = object : BroadcastReceiver() {
        override fun onReceive(c: Context, intent: Intent) {
            prompt?.cancel()
            walking?.cancelled = true; walking = null; pending = null
            message = ""; expanded = false
            closePreview()
        }
    }

    init {
        activity.registerReceiver(lock, IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_USER_BACKGROUND)
        }, Context.RECEIVER_NOT_EXPORTED)
    }

    fun close() {
        prompt?.cancel()
        walking?.cancelled = true
        main.removeCallbacksAndMessages(null)
        activity.unregisterReceiver(lock)
    }

    fun save(out: Bundle) { out.putBoolean("expanded", expanded); out.putString("selected", selected) }

    private val poll = object : Runnable {
        override fun run() {
            if (!expanded) { polling = false; return }
            val now = prefs.report
            if (now != report) { report = now; changed() }
            main.postDelayed(this, 1800)
        }
    }

    /** What follows from the state rather than from a tap: the screen guard, the Back key, the list of saved points. */
    private fun follow() {
        val window = activity.window
        val flag = WindowManager.LayoutParams.FLAG_SECURE
        if (expanded && !protecting && window.attributes.flags and flag == 0) { window.addFlags(flag); protecting = true }
        else if (!expanded && protecting) { window.clearFlags(flag); protecting = false }

        val wantBack = pending != null || walking != null || preview.isNotEmpty()
        if (wantBack != backRegistered) {
            backRegistered = wantBack
            if (wantBack) activity.onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, back)
            else activity.onBackInvokedDispatcher.unregisterOnBackInvokedCallback(back)
        }

        if (!expanded) { loadedFor = null; return }
        if (!polling) { polling = true; main.post(poll) }
        if (loadedFor != report) {
            loadedFor = report
            loading = true
            val asked = report
            Bg.load({
                ReplicaIndex.inventory(prefs.root) to prefs.root.walkTopDown().filter { it.isFile }.sumOf { it.length() }
            }) { (inventory, bytes) ->
                if (asked != loadedFor) return@load
                points = inventory.points
                unreadable = inventory.unreadable
                used = bytes
                loading = false
                changed()
            }
        }
    }

    private fun closePreview() {
        preview = ""; until = 0; selected = ""; only = null; browsing = false; resultText = ""
        changed()
    }

    private fun cancelReview() {
        walking?.cancelled = true
        walking = null
        pending = null
        changed()
    }

    private fun add(uri: Uri?, tree: Boolean, paired: Boolean) {
        if (uri == null || !expanded || !paired || walking != null || saving) return
        val revision = prefs.revision
        val host = Settings(context).server
        message = ""
        val walk = Walk()
        walking = walk
        changed()
        Bg.load({
            runCatching {
                ReplicaTrees(context.contentResolver).review(uri, tree) { if (walk.cancelled) throw CancellationException() }
            }
        }) { result ->
            if (walking !== walk) return@load
            walking = null
            result.onSuccess { pending = ProposedSource(uri, tree, it, host, revision) }.onFailure {
                message = if (it is ReviewLimit) "Das Verzeichnis ist zu groß. Wähle kleinere Ordner."
                    else "Auswahl nicht vollständig lesbar. Prüfe den Zugriff auf die Dateien."
            }
            changed()
        }
    }

    private fun confirm(source: ProposedSource) {
        if (pending !== source || !expanded || saving) return
        pending = null
        saving = true
        changed()
        Bg.load({
            runCatching {
                var revision = source.revision
                if (!prefs.enabled) {  // the first private folder switches the private copies on
                    check(prefs.revision == revision)
                    prefs.enabled = true
                    revision = prefs.revision
                }
                prefs.add(source.uri, source.tree, source.review.name, revision, source.server)
            }.isSuccess
        }) { ok ->
            saving = false
            enabled = prefs.enabled
            ReplicaTask.schedule(context)
            if (ok) {
                sources = prefs.sources
                message = ""
                prefs.report = "Quelle ausgewählt. Wartet auf Verbindung und Ladebedingungen."
                report = prefs.report
                ReplicaTask.now(context)
            } else message = "Kein dauerhafter Zugriff. Wähle eine lokale Datei oder einen Ordner."
            changed()
        }
    }

    private var pairedNow = false

    /** The page Geräte sent the user here to choose a private folder or file: straight to Android's picker. */
    fun choose(file: Boolean) {
        expanded = true
        changed()
        pick(if (file) FILE else FOLDER)
    }

    /** What the page may have changed while this screen was in the background. */
    fun reread() { enabled = prefs.enabled; sources = prefs.sources; changed() }

    /** The pickers' answers; false for a request that is not the panel's. */
    fun onResult(request: Int, result: Int, data: Intent?): Boolean {
        val uri = data?.data.takeIf { result == Activity.RESULT_OK }
        when (request) {
            FOLDER -> add(uri, true, pairedNow)
            FILE -> add(uri, false, pairedNow)
            DESTINATION -> restore(uri)
            else -> return false
        }
        return true
    }

    private fun pick(request: Int) {
        val intent = if (request == FILE) Intent(Intent.ACTION_OPEN_DOCUMENT).setType("*/*")
            else Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
        try { activity.startActivityForResult(intent, request) } catch (_: android.content.ActivityNotFoundException) {}
    }

    private fun restore(uri: Uri?) {
        if (uri != null && (preview.isEmpty() || SystemClock.elapsedRealtime() >= until)) {
            message = "Wähle die Sicherung erneut, um sie zu entsperren."
            closePreview()
        } else if (uri != null && !restoring) {
            restoring = true; message = "Die Dateien werden geprüft …"
            val chosen = selected
            val subset = only
            val known = points
            closePreview()
            Bg.load({
                runCatching {
                    val point = known.first { it.digest == chosen }
                    ReplicaTrees(context.contentResolver).restore(prefs.root, point, uri, subset)
                }
            }) { result ->
                message = when (val failure = result.exceptionOrNull()) {
                    null -> "Im neuen Ordner „" + result.getOrThrow() + "“ wiederhergestellt."
                    is MissingEntry -> "Eine Datei fehlt oder ist beschädigt. Entsperre den Stand und wähle „Nur prüfen“."
                    else -> "Wiederherstellung unvollständig. Prüfe den Zielordner und den Speicherplatz."
                }
                restoring = false
                changed()
            }
        }
    }

    private fun verifyLocal() {
        if (restoring || SystemClock.elapsedRealtime() >= until) return
        val point = points.firstOrNull { it.digest == selected } ?: return
        val subset = only
        val expiry = until
        restoring = true
        resultText = "Die Dateien werden offline geprüft …"
        changed()
        Bg.load({
            runCatching {
                val rows = ReplicaIndex(point.file, point.digest).entries.forRecovery(subset)
                ReplicaDisk(prefs.root, Long.MAX_VALUE).checkLocal(rows)
            }.getOrNull()
        }) { checked ->
            if (until == expiry && SystemClock.elapsedRealtime() < expiry) {
                resultText = if (checked == null) "Prüfung fehlgeschlagen. Prüfe das Verzeichnis."
                else (listOf("In Ordnung: ${checked.verified}. Fehler: ${checked.failed}.") + checked.examples).joinToString("\n")
            } else message = if (checked != null && checked.failed == 0) "Offline geprüft. Alle Dateien in Ordnung."
                else "Prüfung fehlgeschlagen. Entsperre den Stand und prüfe die Dateien erneut."
            restoring = false
            changed()
        }
    }

    private fun unlock(point: SavedPoint) {
        if (prompt != null) return
        val signal = CancellationSignal()
        prompt = signal
        val auth = BiometricPrompt.Builder(activity).setTitle("Sicherung öffnen")
            .setAllowedAuthenticators(Authenticators.BIOMETRIC_STRONG or Authenticators.DEVICE_CREDENTIAL).build()
        auth.authenticate(signal, activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                prompt = null
                message = "Gesperrt. $errString"
                changed()
            }
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                prompt = null
                if (signal.isCanceled) return
                closePreview()
                selected = point.digest
                message = ""
                changed()
                Bg.load({
                    runCatching {
                        val index = ReplicaIndex(point.file, point.digest, retain = 8)
                        index.entries.joinToString("\n") { it.path.joinToString("/").takeLast(96) } +
                            if (index.total > 8) "\nund " + (index.total - 8) + " weitere" else ""
                    }.getOrNull()
                }) { content ->
                    if (selected != point.digest || !expanded) return@load
                    if (content == null) message = "Das Verzeichnis ist beschädigt."
                    else {
                        preview = "Stand " + point.digest.take(8) + "\n" + content
                        until = SystemClock.elapsedRealtime() + 120000
                        main.postDelayed({ if (SystemClock.elapsedRealtime() >= until) closePreview() }, 120000)
                    }
                    changed()
                }
            }
        })
    }

    // ---- views

    private fun Scope.action(text: () -> String, action: () -> kotlin.Unit): View {
        val line = link("", action = action)
        bind { line.say(text()) }
        return line
    }
    private fun Scope.action(text: String, action: () -> kotlin.Unit): View = link(text, action = action)

    fun Scope.view(paired: Boolean, recovery: Boolean = false): View = card().apply {
        pairedNow = paired
        addView(column(4f).apply {
            setPadding(ctx.dp(16), ctx.dp(6), ctx.dp(16), ctx.dp(6))
            val toggle = action({ if (expanded) "Sicherungen ausblenden" else "Dateien sichern und wiederherstellen" }) {
                expanded = !expanded
                if (!expanded) { closePreview(); cancelReview() } else changed()
            }
            bind { toggle.visibility = if (!recovery || !expanded) View.VISIBLE else View.GONE }
            addView(toggle)
            bind { follow() }
            addView(slot(4f, key = { expanded && paired }) { box, show -> if (show) sending(box) })
            addView(slot(4f, key = { expanded }) { box, show -> if (show) onThisPhone(box) })
        })
    }

    private fun Scope.sending(box: ViewGroup) {
        box.addView(switchRow("Private Ordner und zusätzliche Kopien", "Was dazugehört, steht in Monet unter Geräte.", { enabled }, true) {
            enabled = it; prefs.enabled = it
            if (!it) cancelReview()
            ReplicaTask.schedule(context)
            changed()
        })
        box.addView(slot(4f, key = { enabled || saving || walking != null || pending != null }) { inner, on ->
            if (!on) return@slot
            inner.addView(label("Deine privaten Dateien bleiben außerhalb der Mediathek. Für Kopien vom Server gelten WLAN und Laden wie für Fotos.", 14f, p.muted))
            inner.addView(action({ "Speichergrenze ändern · $budget GiB" }) {
                budget = when (budget) { 2 -> 4; 4 -> 8; 8 -> 16; 16 -> 32; 32 -> 64; else -> 2 }
                prefs.budget = budget
                changed()
            })
            inner.addView(slot(4f, key = { sources }) { list, all ->
                for (source in all) list.addView(action("Quelle entfernen · " + source.name) {
                    cancelReview()
                    prefs.remove(source); sources = prefs.sources
                    ReplicaTask.now(context)
                    message = "Quelle entfernt. Vorhandene Sicherungen bleiben erhalten."
                    changed()
                })
            })
            inner.addView(slot(4f, key = { listOf(saving, walking != null, pending) }) { step, _ ->
                val proposal = pending
                when {
                    saving -> step.addView(label("Zugriff wird gespeichert …", 14f, p.muted))
                    walking != null -> {
                        step.addView(label("Einträge werden gezählt. Noch nichts gesendet.", 14f, p.muted))
                        step.addView(action("Abbrechen") { cancelReview() })
                    }
                    proposal != null -> {
                        val review = proposal.review
                        val amount = Formatter.formatFileSize(context, review.bytes)
                        step.addView(label("„${review.name}“ privat sichern?", 17f, p.ink, SEMIBOLD))
                        step.addView(label("Dateien: ${review.files} · Ordner: ${review.folders} · Versteckt: ${review.hidden}", 14f, p.ink))
                        step.addView(label(if (review.unknown > 0) "Mindestens $amount · Größe unbekannt bei ${review.unknown} Dateien" else amount, 14f, p.muted))
                        step.addView(label("Ziel · ${proposal.server}\nAuch versteckte Dateien und spätere Änderungen werden übertragen. Die Fotosicherung kann Bilder unabhängig davon im Haushalt teilen.", 14f, p.muted))
                        step.addView(action("Privat sichern") { confirm(proposal) })
                        step.addView(action("Abbrechen") { cancelReview() })
                    }
                    else -> {
                        step.addView(action("Privaten Ordner auswählen") { pick(FOLDER) })
                        step.addView(action("Einzelne Datei auswählen") { pick(FILE) })
                    }
                }
            })
            inner.addView(pill({ "Sicherungen prüfen" }) {
                prefs.report = "Wartet auf Verbindung und Ladebedingungen."
                report = prefs.report; message = ""
                ReplicaTask.now(context)
                changed()
            })
            inner.addView(live(text(14f, p.muted)) { report.ifEmpty { null } })
        })
    }

    private fun Scope.onThisPhone(box: ViewGroup) {
        box.addView(label("Auf diesem Telefon", 18f, display = true).apply { setPadding(0, ctx.dp(10), 0, 0) })
        box.addView(live(text(14f, p.muted)) { if (used >= 0L) "Belegt durch Sicherungen · " + Formatter.formatFileSize(context, used) else null })
        box.addView(label("Bei der Deinstallation gehen lokale Kopien verloren. Wähle einen Stand, um ihn in einen neuen Ordner zu kopieren.", 14f, p.muted))
        box.addView(live(text(14f, p.ink)) { message.ifEmpty { null } })
        box.addView(live(text(14f, p.muted)) {
            when {
                loading -> "Sicherungen werden geladen …"
                unreadable > 0 -> null
                points.isEmpty() -> "Noch keine Sicherung auf diesem Telefon."
                else -> null
            }
        })
        box.addView(live(text(14f, p.ink)) {
            if (!loading && unreadable > 0) "Nicht lesbare Verzeichnisse · $unreadable. Prüfe die Sicherungen erneut. Behalte deine anderen Kopien." else null
        })
        box.addView(slot(4f, key = { listOf(preview, browsing, restoring, points, only != null) }) { area, _ ->
            if (preview.isEmpty()) {
                if (!restoring) for (point in points) {
                    val date = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.MEDIUM).format(Date(point.created))
                    val files = if (point.count == 1) "1 Datei" else "${point.count} Dateien"
                    area.addView(action("${point.label} · $date · $files · ${point.digest.take(8)}") { unlock(point) })
                }
                return@slot
            }
            val chosen = points.firstOrNull { it.digest == selected }
            if (chosen == null) {
                area.addView(label("Sicherung nicht mehr verfügbar.", 14f, p.muted))
                area.addView(action("Schließen") { closePreview() })
            } else if (browsing) {
                chooseEntry(area, chosen)
            } else {
                area.addView(live(text(14f, p.ink)) { only?.let { "Nur „$it“ ohne vollständiges Verzeichnis." } ?: preview })
                area.addView(live(text(14f, p.ink)) { resultText.ifEmpty { null } })
                if (!restoring) {
                    area.addView(action("Datei oder Ordner auswählen") { browsing = true; changed() })
                    if (only != null) area.addView(action("Gesamten Stand wählen") { only = null; resultText = ""; changed() })
                    area.addView(action("Nur prüfen") { verifyLocal() })
                    area.addView(action("Ziel für die Wiederherstellung wählen") { pick(DESTINATION) })
                    area.addView(action("Abbrechen") { closePreview() })
                }
            }
        })
        box.addView(View(ctx), 0, ctx.dp(6))
    }

    /** Search stays in memory only for the unlocked preview. Keep rows bounded in this scrolling panel. */
    private fun Scope.chooseEntry(box: ViewGroup, point: SavedPoint) {
        var paths: List<ReplicaIndex.Row>? = null
        var failed = false
        var text = ""
        var page = 0
        var matches: List<ReplicaIndex.Row>? = null
        var asked = 0
        var version = 0
        fun search(delay: Long) {
            val all = paths ?: return
            val mine = ++asked
            matches = null
            version++
            changed()
            val term = text
            val skip = page * 10
            main.postDelayed({
                if (mine != asked) return@postDelayed
                Bg.load({ all.asSequence().filter { it.name.contains(term, ignoreCase = true) }.drop(skip).take(11).toList() }) {
                    if (mine == asked) { matches = it; version++; changed() }
                }
            }, delay)
        }
        box.addView(field("Datei oder Ordner suchen", "", Keyboard.SEARCH, Keyboard.DONE) {
            if (it.trim() != text) { text = it.trim(); page = 0; search(200) }
        })
        box.addView(action("Zurück zur Vorschau") { browsing = false; changed() })
        box.addView(slot(4f, key = { version }) { list, _ ->
            val rows = matches
            when {
                failed -> list.addView(label("Das Verzeichnis ist beschädigt.", 14f, p.muted))
                rows == null -> list.addView(label("Einträge werden gesucht …", 14f, p.muted))
                rows.isEmpty() -> list.addView(label("Kein passender Eintrag.", 14f, p.muted))
                else -> {
                    if (page > 0) list.addView(action("Vorige Seite") { page--; search(0) })
                    for (row in rows.take(10)) list.addView(action(row.name + if (row.folder) " · Ordner" else "") {
                        only = row.name; resultText = ""; browsing = false; changed()
                    })
                    if (rows.size > 10) list.addView(action("Nächste Seite") { page++; search(0) })
                }
            }
        })
        Bg.load({ runCatching { ReplicaIndex(point.file, point.digest, retain = 0, names = true).paths }.getOrNull() }) {
            paths = it
            failed = it == null
            if (failed) { version++; changed() } else search(0)
        }
    }

    private companion object {
        const val FOLDER = 101
        const val FILE = 102
        const val DESTINATION = 103
    }
}
