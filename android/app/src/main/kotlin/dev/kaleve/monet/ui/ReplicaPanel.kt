package dev.kaleve.monet.ui

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter

import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.net.Uri
import android.os.CancellationSignal
import android.os.SystemClock
import android.text.format.Formatter
import android.view.WindowManager
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.ui.text.input.ImeAction
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.kaleve.monet.data.*
import dev.kaleve.monet.core.ReplicaDisk
import dev.kaleve.monet.core.PrivateReview
import dev.kaleve.monet.core.ReviewLimit
import dev.kaleve.monet.core.checkLocal
import dev.kaleve.monet.core.forRecovery
import dev.kaleve.monet.work.ReplicaWorker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.DateFormat
import java.util.Date

private data class ProposedSource(val uri: Uri, val tree: Boolean, val review: PrivateReview,
                                  val server: String, val revision: Long)

@Composable
private fun Action(text: String, p: Palette, action: () -> Unit) {
    Txt(text,p,15f,p.water,FontWeight.SemiBold,modifier = Modifier.fillMaxWidth()
        .clickable(role = Role.Button,onClick = action).padding(vertical=12.dp))
}

/** Search stays in memory only for the unlocked preview. Keep rows bounded in this scrolling panel. */
@Composable
private fun ChooseEntry(p: Palette, point: SavedPoint, done: (String?) -> Unit) {
    val search = remember(point.digest) { TextFieldState() }
    val text = search.text.toString().trim()
    var paths by remember { mutableStateOf<List<ReplicaIndex.Row>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var page by remember(text) { mutableIntStateOf(0) }
    var matches by remember(text,page) { mutableStateOf<List<ReplicaIndex.Row>?>(null) }
    LaunchedEffect(point.digest) {
        paths = withContext(Dispatchers.IO) {
            runCatching { ReplicaIndex(point.file,point.digest,retain=0,names=true).paths }.getOrNull()
        }
        failed = paths == null
    }
    LaunchedEffect(text,page,paths) {
        val all = paths ?: return@LaunchedEffect
        if (text.isNotEmpty()) delay(200)
        matches = withContext(Dispatchers.Default) {
            all.asSequence().filter { it.name.contains(text,ignoreCase=true) }.drop(page*10).take(11).toList()
        }
    }
    Field(search,"Datei oder Ordner suchen",p,KeyboardOptions(autoCorrectEnabled=false,imeAction=ImeAction.Done),enabled=true)
    Action("Zurück zur Vorschau",p) { done(null) }
    val rows = matches
    when {
        failed -> Txt("Das Verzeichnis ist beschädigt.",p,14f,p.muted)
        rows == null -> Txt("Einträge werden gesucht …",p,14f,p.muted)
        rows.isEmpty() -> Txt("Kein passender Eintrag.",p,14f,p.muted)
        else -> {
            if (page > 0) Action("Vorige Seite",p) { page-- }
            for (row in rows.take(10)) Action(row.name + if (row.folder) " · Ordner" else "",p) { done(row.name) }
            if (rows.size > 10) Action("Nächste Seite",p) { page++ }
        }
    }
}

/** Also available from the unpaired screen when the home server is gone. */
@Composable
fun ReplicaPanel(p: Palette, paired: Boolean, recovery: Boolean = false) {
    val context = LocalContext.current.applicationContext
    val activity = LocalActivity.current
    val prefs = remember { ReplicaPreferences(context) }
    val scope = rememberCoroutineScope()
    var expanded by rememberSaveable { mutableStateOf(recovery) }
    var enabled by remember { mutableStateOf(prefs.enabled) }
    var budget by remember { mutableIntStateOf(prefs.budget) }
    var report by remember { mutableStateOf(prefs.report) }
    var sources by remember { mutableStateOf(prefs.sources) }
    var message by remember { mutableStateOf("") }
    var points by remember { mutableStateOf<List<SavedPoint>>(emptyList()) }
    var used by remember { mutableLongStateOf(-1L) }
    var unreadable by remember { mutableIntStateOf(0) }
    var selected by rememberSaveable { mutableStateOf("") }
    var preview by remember { mutableStateOf("") }
    var only by remember { mutableStateOf<String?>(null) }
    var browsing by remember { mutableStateOf(false) }
    var resultText by remember { mutableStateOf("") }
    var until by remember { mutableLongStateOf(0) }
    var prompt by remember { mutableStateOf<CancellationSignal?>(null) }
    var pending by remember { mutableStateOf<ProposedSource?>(null) }
    var reviewing by remember { mutableStateOf<Job?>(null) }
    var saving by remember { mutableStateOf(false) }
    fun cancelReview() {
        reviewing?.cancel()
        reviewing = null
        pending = null
    }
    BackHandler(enabled=pending != null || reviewing != null) { cancelReview() }
    DisposableEffect(activity,expanded) {
        val window = activity?.window
        val flag = WindowManager.LayoutParams.FLAG_SECURE
        val protect = expanded && window != null && window.attributes.flags and flag == 0
        if (protect) window.addFlags(flag)
        onDispose { if (protect) window.clearFlags(flag) }
    }
    fun closePreview() {
        preview = ""; until = 0; selected = ""; only = null; browsing = false; resultText = ""
    }
    BackHandler(enabled=preview.isNotEmpty()) {
        if (browsing) browsing = false else closePreview()
    }
    DisposableEffect(activity) {
        val lock = object: BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
                prompt?.cancel()
                closePreview(); cancelReview(); message = ""; expanded = false
            }
        }
        context.registerReceiver(lock,IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_OFF)
            addAction(Intent.ACTION_USER_BACKGROUND)
        },Context.RECEIVER_NOT_EXPORTED)
        onDispose { prompt?.cancel(); context.unregisterReceiver(lock) }
    }
    var restoring by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }

    fun add(uri: Uri?, tree: Boolean) {
        if (uri == null || !expanded || !enabled || !paired || reviewing != null || saving) return
        val revision = prefs.revision
        val host = Settings(context).server
        message = ""
        reviewing = scope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching { ReplicaTrees(context.contentResolver).review(uri,tree) { ensureActive() } }
            }
            reviewing = null
            result.onSuccess { pending = ProposedSource(uri,tree,it,host,revision) }.onFailure {
                message = if (it is ReviewLimit) "Das Verzeichnis ist zu groß. Wähle kleinere Ordner."
                    else "Auswahl nicht vollständig lesbar. Prüfe den Zugriff auf die Dateien."
            }
        }
    }
    fun confirm(source: ProposedSource) {
        if (pending !== source || !expanded || !enabled || saving) return
        pending = null
        saving = true
        scope.launch {
            val ok = withContext(Dispatchers.IO) {
                runCatching { prefs.add(source.uri,source.tree,source.review.name,source.revision,source.server) }.isSuccess
            }
            saving = false
            if (ok) {
                sources = prefs.sources
                message = ""
                prefs.report = "Quelle ausgewählt. Wartet auf Verbindung und Ladebedingungen."
                report = prefs.report
                ReplicaWorker.now(context)
            } else message = "Kein dauerhafter Zugriff. Wähle eine lokale Datei oder einen Ordner."
        }
    }
    val folder = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { add(it,true) }
    val file = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { add(it,false) }
    val destination = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null && (preview.isEmpty() || SystemClock.elapsedRealtime() >= until)) {
            message = "Wähle die Sicherung erneut, um sie zu entsperren."
            closePreview()
        } else if (uri != null && !restoring) scope.launch {
            restoring = true; message = "Die Dateien werden geprüft …"
            val chosen = selected
            val subset = only
            closePreview()
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val point = points.first { it.digest == chosen }
                    ReplicaTrees(context.contentResolver).restore(prefs.root,point,uri,subset)
                }
            }
            message = when (val failure = result.exceptionOrNull()) {
                null -> "Im neuen Ordner „" + result.getOrThrow() + "“ wiederhergestellt."
                is MissingEntry -> "Eine Datei fehlt oder ist beschädigt. Entsperre den Stand und wähle „Nur prüfen“."
                else -> "Wiederherstellung unvollständig. Prüfe den Zielordner und den Speicherplatz."
            }
            restoring = false
        }
    }
    fun verifyLocal() {
        if (restoring || SystemClock.elapsedRealtime() >= until) return
        val point = points.firstOrNull { it.digest == selected } ?: return
        val subset = only
        val expiry = until
        restoring = true
        resultText = "Die Dateien werden offline geprüft …"
        scope.launch {
            try {
                val checked = withContext(Dispatchers.IO) {
                    runCatching {
                        val rows = ReplicaIndex(point.file,point.digest).entries.forRecovery(subset)
                        ReplicaDisk(prefs.root,Long.MAX_VALUE).checkLocal(rows) { ensureActive() }
                    }.getOrNull()
                }
                if (until == expiry && SystemClock.elapsedRealtime() < expiry) {
                    resultText = if (checked == null) "Prüfung fehlgeschlagen. Prüfe das Verzeichnis."
                    else (listOf("In Ordnung: ${checked.verified}. Fehler: ${checked.failed}.") + checked.examples).joinToString("\n")
                } else message = if (checked != null && checked.failed == 0) "Offline geprüft. Alle Dateien in Ordnung."
                    else "Prüfung fehlgeschlagen. Entsperre den Stand und prüfe die Dateien erneut."
            } finally { restoring = false }
        }
    }
    fun unlock(point: SavedPoint) {
        if (activity == null || prompt != null) return
        val signal = CancellationSignal()
        prompt = signal
        val auth = BiometricPrompt.Builder(activity).setTitle("Sicherung öffnen")
            .setAllowedAuthenticators(Authenticators.BIOMETRIC_STRONG or Authenticators.DEVICE_CREDENTIAL).build()
        auth.authenticate(signal,activity.mainExecutor,object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                prompt = null
                message = "Gesperrt. $errString"
            }
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                prompt = null
                if (signal.isCanceled) return
                closePreview()
                selected = point.digest
                message = ""
                scope.launch {
                    val content = withContext(Dispatchers.IO) {
                        runCatching {
                            val index = ReplicaIndex(point.file,point.digest,retain=8)
                            index.entries.joinToString("\n") { it.path.joinToString("/").takeLast(96) } +
                                if (index.total > 8) "\nund " + (index.total-8) + " weitere" else ""
                        }.getOrNull()
                    }
                    if (selected != point.digest || !expanded) return@launch
                    if (content == null) message = "Das Verzeichnis ist beschädigt."
                    else {
                        preview = "Stand " + point.digest.take(8) + "\n" + content
                        until = SystemClock.elapsedRealtime() + 120000
                        delay(120000)
                        if (SystemClock.elapsedRealtime() >= until) closePreview()
                    }
                }
            }
        })
    }
    LaunchedEffect(expanded) {
        while (expanded) {
            report = prefs.report
            delay(1800)
        }
    }
    LaunchedEffect(expanded,report) {
        if (expanded) {
            loading = true
            val status = withContext(Dispatchers.IO) {
                ReplicaIndex.inventory(prefs.root) to prefs.root.walkTopDown().filter { it.isFile }.sumOf { it.length() }
            }
            points = status.first.points
            unreadable = status.first.unreadable
            used = status.second
            loading = false
        }
    }
    Card(p) {
        Column(Modifier.padding(horizontal=16.dp,vertical=6.dp),verticalArrangement=Arrangement.spacedBy(4.dp)) {
            if (!recovery || !expanded) Action(if (expanded) "Sicherungen ausblenden" else "Dateien sichern und wiederherstellen",p) {
                expanded = !expanded
                if (!expanded) { closePreview(); cancelReview() }
            }
            if (expanded) {
                if (paired) {
                    SwitchRow("Lokale Kopien", "Auswahl in Monet unter Geräte",enabled,p,true) {
                        enabled = it; prefs.enabled = it
                        if (!it) cancelReview()
                        ReplicaWorker.schedule(context)
                    }
                    if (enabled) {
                        Txt("Deine privaten Dateien bleiben außerhalb der Mediathek. Für Kopien vom Server gelten WLAN und Laden wie für Fotos.",p,14f,p.muted)
                        Action("Speichergrenze ändern · $budget GiB",p) {
                            budget = when (budget) { 2 -> 4; 4 -> 8; 8 -> 16; 16 -> 32; 32 -> 64; else -> 2 }
                            prefs.budget = budget
                        }
                        for (source in sources) {
                            Action("Quelle entfernen · " + source.name,p) {
                                cancelReview()
                                prefs.remove(source); sources = prefs.sources
                                ReplicaWorker.now(context)
                                message = "Quelle entfernt. Vorhandene Sicherungen bleiben erhalten."
                            }
                        }
                        val proposal = pending
                        when {
                            saving -> Txt("Zugriff wird gespeichert …",p,14f,p.muted)
                            reviewing != null -> {
                                Txt("Einträge werden gezählt. Noch nichts gesendet.",p,14f,p.muted)
                                Action("Abbrechen",p) { cancelReview() }
                            }
                            proposal != null -> {
                                val review = proposal.review
                                val amount = Formatter.formatFileSize(context,review.bytes)
                                Txt("„${review.name}“ privat sichern?",p,17f,p.ink,FontWeight.SemiBold)
                                Txt("Dateien: ${review.files} · Ordner: ${review.folders} · Versteckt: ${review.hidden}",p,14f,p.ink)
                                Txt(if (review.unknown > 0) "Mindestens $amount · Größe unbekannt bei ${review.unknown} Dateien" else amount,p,14f,p.muted)
                                Txt("Ziel · ${proposal.server}\nAuch versteckte Dateien und spätere Änderungen werden übertragen. Die Fotosicherung kann Bilder unabhängig davon im Haushalt teilen.",p,14f,p.muted)
                                Action("Privat sichern",p) { confirm(proposal) }
                                Action("Abbrechen",p) { cancelReview() }
                            }
                            else -> {
                                Action("Privaten Ordner auswählen",p) { folder.launch(null) }
                                Action("Einzelne Datei auswählen",p) { file.launch(arrayOf("*/*")) }
                            }
                        }
                        PillButton("Sicherungen prüfen",p) {
                            prefs.report = "Wartet auf Verbindung und Ladebedingungen."
                            report = prefs.report; message = ""
                            ReplicaWorker.now(context)
                        }
                        if (report.isNotEmpty()) Txt(report,p,14f,p.muted)
                    }
                }
                Txt("Auf diesem Telefon",p,18f,display=true,modifier=Modifier.padding(top=10.dp))
                if (used >= 0L) Txt("Belegt durch Sicherungen · " + Formatter.formatFileSize(context,used),p,14f,p.muted)
                Txt("Bei der Deinstallation gehen lokale Kopien verloren. Wähle einen Stand, um ihn in einen neuen Ordner zu kopieren.",p,14f,p.muted)
                if (message.isNotEmpty()) Txt(message,p,14f,p.ink)
                if (loading) Txt("Sicherungen werden geladen …",p,14f,p.muted)
                else if (unreadable > 0) Txt("Nicht lesbare Verzeichnisse · $unreadable. Prüfe die Sicherungen erneut. Behalte deine anderen Kopien.",p,14f,p.ink)
                else if (points.isEmpty()) Txt("Noch keine Sicherung auf diesem Telefon.",p,14f,p.muted)
                if (preview.isNotEmpty()) {
                    val chosen = points.firstOrNull { it.digest == selected }
                    if (chosen == null) {
                        Txt("Sicherung nicht mehr verfügbar.",p,14f,p.muted)
                        Action("Schließen",p) { closePreview() }
                    } else if (browsing) {
                        ChooseEntry(p,chosen) {
                            if (it != null) { only = it; resultText = "" }
                            browsing = false
                        }
                    } else {
                        Txt(only?.let { "Nur „$it“ ohne vollständiges Verzeichnis." } ?: preview,p,14f,p.ink)
                        if (resultText.isNotEmpty()) Txt(resultText,p,14f,p.ink)
                        if (!restoring) {
                            Action("Datei oder Ordner auswählen",p) { browsing = true }
                            if (only != null) Action("Gesamten Stand wählen",p) { only = null; resultText = "" }
                            Action("Nur prüfen",p) { verifyLocal() }
                            Action("Ziel für die Wiederherstellung wählen",p) { destination.launch(null) }
                            Action("Abbrechen",p) { closePreview() }
                        }
                    }
                } else if (!restoring) for (point in points) {
                    val date = DateFormat.getDateTimeInstance(DateFormat.SHORT,DateFormat.MEDIUM).format(Date(point.created))
                    val files = if (point.count == 1) "1 Datei" else "${point.count} Dateien"
                    Action("${point.label} · $date · $files · ${point.digest.take(8)}",p) {
                        unlock(point)
                    }
                }
                Spacer(Modifier.height(6.dp))
            }
        }
    }
}
