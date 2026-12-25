package dev.kaleve.monet.ui

import android.graphics.Bitmap
import android.text.format.Formatter
import android.util.Size
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.text.BasicText
import dev.kaleve.monet.R
import dev.kaleve.device.isCompleteCode
import dev.kaleve.monet.core.*
import dev.kaleve.monet.core.Unit as AgoUnit
import dev.kaleve.monet.data.Media
import dev.kaleve.monet.work.BackupState
import kotlinx.coroutines.launch
import java.text.NumberFormat
import java.util.Locale

private val de = Locale.GERMANY
private fun num(n: Int): String = NumberFormat.getIntegerInstance(de).format(n)

/** Small counts are written out like the design does ("zwölf"); larger ones are digits. */
@Composable
private fun word(n: Int): String {
    val words = stringArrayResource(R.array.zahlwoerter)
    return if (n in 1..12) words[n - 1] else num(n)
}
@Composable private fun stringArrayResource(id: Int): Array<String> = LocalContext.current.resources.getStringArray(id)
@Composable private fun cap(s: String) = s.replaceFirstChar { it.uppercase(de) }

@Composable
private fun kinds(photos: Int, videos: Int): String = when {
    photos > 0 && videos > 0 -> stringResource(R.string.n_fotos_videos, num(photos + videos))
    videos > 0 -> pluralStringResource(R.plurals.n_videos, videos, num(videos))
    else -> pluralStringResource(R.plurals.n_fotos, photos, num(photos))
}

@Composable
fun Root(model: Model, p: Palette, requestPermissions: () -> kotlin.Unit, onFree: (Model) -> kotlin.Unit) {
    CompositionLocalProvider(LocalStyle provides model.style) {
        BoxWithConstraints(Modifier.fillMaxSize().background(p.ground).systemBarsPadding().imePadding(), contentAlignment = Alignment.TopCenter) {
            val short = maxHeight < 455.dp
            val compact = maxHeight < 610.dp || LocalDensity.current.fontScale > 1.25f
            Column(Modifier.widthIn(max = 584.dp).fillMaxSize()) {
                if (model.paired) StatusScreen(model, p, short, compact, requestPermissions, onFree) else PairScreen(model, p, short)
            }
        }
    }
}

/** No server check, pairing, notification or photo permission prompt in this flow. */
@Composable
fun OfflineRecovery(model: Model, p: Palette) {
    CompositionLocalProvider(LocalStyle provides model.style) {
        Box(Modifier.fillMaxSize().background(p.ground).systemBarsPadding(),contentAlignment=Alignment.TopCenter) {
            Column(Modifier.widthIn(max=584.dp).fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement=Arrangement.spacedBy(14.dp)) {
                Header(p,"Ohne Server wiederherstellen",short=true)
                Txt("Wiederherstellen",p,30f,p.ink,display=true)
                Txt("Hier findest du nur die Stände, die dieses Telefon vollständig empfangen hat. Zum Öffnen brauchst du die Bildschirmsperre.",p,15f,p.muted)
                ReplicaPanel(p,paired=false,recovery=true)
            }
        }
    }
}

@Composable
private fun Header(p: Palette, status: String?, short: Boolean, pairing: Boolean = false) {
    val style = LocalStyle.current
    Box(Modifier.fillMaxWidth().clip(style.shape(16.dp)).background(p.ink)) {
        val ratio = if (pairing || LocalDensity.current.fontScale > 1.25f) 2.08f else 3.12f
        Spacer(Modifier.fillMaxWidth().heightIn(max = if (short) 104.dp else if (pairing) 222.dp else 156.dp).aspectRatio(ratio))
        Image(painterResource(style.painting), null, Modifier.matchParentSize(), contentScale = ContentScale.Crop)
        Box(Modifier.matchParentSize().background(Brush.verticalGradient(
            listOf(Color.Transparent, Color.Black.copy(alpha = .23f), Color.Black.copy(alpha = .72f)))))
        Column(Modifier.align(Alignment.BottomStart).padding(horizontal = 18.dp, vertical = 14.dp)) {
            Txt(style.brand, p, if (pairing) 39f else 32f, Color.White, display = true, lineHeight = 1.14f)
            if (status != null) Txt(status, p, 14f, Color.White, FontWeight.Medium)
        }
    }
}

@Composable
fun ColumnScope.PairScreen(model: Model, p: Palette, short: Boolean) {
    val scope = rememberCoroutineScope()
    val server = rememberTextFieldState(model.settings.server)
    val code = rememberTextFieldState()
    var camera by rememberSaveable { mutableStateOf(!model.settings.pairedAgain) }
    var screenshots by rememberSaveable { mutableStateOf(false) }
    val scroll = rememberScrollState()
    var enteringCode by remember { mutableStateOf(false) }
    val keyboard = WindowInsets.ime.getBottom(LocalDensity.current)
    LaunchedEffect(keyboard, enteringCode) {
        if (keyboard > 0 && enteringCode) scroll.scrollTo(scroll.maxValue)
    }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<PairError?>(null) }
    LaunchedEffect(server.text, code.text) { error = null }
    Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(horizontal = 18.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(19.dp)) {
        Header(p, null, short, pairing = true)
        Column(Modifier.padding(horizontal = 2.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            DabTitle(stringResource(R.string.pair_title), p)
            Txt(stringResource(R.string.pair_hint), p, 15f, p.muted)
            if (model.settings.pairedAgain) Txt("Nach dem Verbinden wählst du neu, welche Dateien und Fotoordner du sichern möchtest.",p,14f,p.muted)
        }
        if (!model.settings.pairedAgain) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Txt("Automatisch in der Mediathek sichern",p,17f,weight=FontWeight.SemiBold)
                Txt("Dein Haushalt kann diese Fotos und Videos sehen. Private Dateien wählst du später separat aus.",p,14f,p.muted)
                Card(p) {
                    SwitchRow(stringResource(R.string.kamera), null, camera, p, true) { if (!busy) camera = it }
                    SwitchRow("Screenshots", null, screenshots, p, false) { if (!busy) screenshots = it }
                }
            }
        }
        Field(server, stringResource(R.string.pair_server), p,
            KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next), enabled = !busy)
        Field(code, stringResource(R.string.pair_code), p,
            KeyboardOptions(keyboardType = KeyboardType.Ascii, capitalization = KeyboardCapitalization.Characters,
                autoCorrectEnabled = false, imeAction = ImeAction.Done),
            enabled = !busy, code = true) { enteringCode = it }
        error?.let {
            Txt(stringResource(when (it) {
                PairError.Code -> R.string.pair_err_code; PairError.Server -> R.string.pair_err_server
                PairError.Network -> R.string.pair_err_network; PairError.Rate -> R.string.pair_err_rate
            }), p, 14f, p.ink, FontWeight.Medium)
        }
        PillButton(stringResource(if (busy) R.string.pair_busy else R.string.pair_go), p, enabled = server.text.isNotBlank() && isCompleteCode(code.text.toString()) && !busy) {
            busy = true; error = null
            val choices = buildSet {
                if (camera) add("Camera")
                if (screenshots) add("Screenshots")
            }
            scope.launch { error = model.pair(server.text.toString(), code.text.toString(), choices); busy = false }
        }
        ReplicaPanel(p, paired = false)
    }
}

@Composable
fun ColumnScope.StatusScreen(model: Model, p: Palette, short: Boolean, compact: Boolean, requestPermissions: () -> kotlin.Unit, onFree: (Model) -> kotlin.Unit) {
    val ctx = LocalContext.current
    val s = model.status
    val progress by BackupState.running.collectAsState()
    val now by produceState(System.currentTimeMillis(), model.lastBackupAt, progress) {
        while (true) { value = System.currentTimeMillis(); kotlinx.coroutines.delay(20_000) }
    }
    val running = progress

    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 14.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Header(p, when (model.connected) {
            true -> stringResource(R.string.verbunden); false -> stringResource(R.string.nicht_erreichbar); null -> null
        }, short)
        Column(Modifier.padding(horizontal = 4.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            DabTitle(when {
                running != null -> stringResource(R.string.sichert_von_titel, num(running.done), num(running.total))
                s.pending > 0 -> pluralStringResource(R.plurals.noch_offen, s.pending, num(s.pending))
                !model.hasAccess || model.partial || s.folders.none { it.on } -> stringResource(R.string.channel_name)
                else -> stringResource(R.string.alles_gesichert)
            }, p)
            Txt(if (model.hasAccess && s.folders.isNotEmpty() && s.folders.none { it.on })
                "Wähle die Fotoordner, die du auf diesem Server sichern möchtest." else subtitle(model.lastBackupAt, now, s), p, 15f, p.muted)
            Txt(stringResource(R.string.fotos_ansehen), p, 15f, p.water, FontWeight.SemiBold,
                modifier = Modifier.clickable(role = Role.Button) { dev.kaleve.monet.BrowseActivity.start(ctx) }.padding(vertical = 12.dp))
        }

        if (!model.hasAccess || model.partial) {
            Card(p) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Txt(stringResource(if (model.partial) R.string.zugriff_teil_titel else R.string.zugriff_titel), p, weight = FontWeight.SemiBold)
                    Txt(stringResource(if (model.partial) R.string.zugriff_teil_text else R.string.zugriff_text), p, 14f, p.muted)
                    Txt(stringResource(when {
                        model.blocked -> R.string.zugriff_einstellungen
                        model.partial -> R.string.zugriff_alle
                        else -> R.string.zugriff_knopf
                    }), p, 14f, p.water, FontWeight.SemiBold, modifier = Modifier.clickable(role = Role.Button) { requestPermissions() }.padding(vertical = 12.dp))
                }
            }
        }

        if (s.pending > 0) QueueCard(model, p, s, running != null)
        ReplicaPanel(p, paired = true)

        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Txt(stringResource(R.string.ordner_titel), p, 22f, display = true, lineHeight = 1.2f, modifier = Modifier.padding(start = 4.dp, end = 4.dp, top = 6.dp))
            Card(p) {
                s.folders.forEachIndexed { i, f ->
                    val label = if (f.name == "Camera") stringResource(R.string.kamera) else f.name
                    val count = if (f.photos + f.videos == 0) "Zurzeit keine sichtbaren Fotos oder Videos"
                    else if (f.on) kinds(f.photos, f.videos)
                    else (if (f.videos == 0) pluralStringResource(R.plurals.n_bilder, f.photos, num(f.photos)) else kinds(f.photos, f.videos)) + stringResource(R.string.nicht_gesichert)
                    SwitchRow(label, count, f.on, p, i == 0) { model.setFolder(f, it) }
                }
                if (s.folders.isEmpty()) Box(Modifier.padding(16.dp)) { Txt(stringResource(R.string.keine_ordner), p, 14f, p.muted) }
            }
        }

        Card(p) {
            SwitchRow(stringResource(R.string.nur_wlan), null, model.wifiOnly, p, true) { model.setWifi(it) }
            SwitchRow(stringResource(R.string.nur_laden), null, model.chargingOnly, p, false) { model.setCharging(it) }
        }
        DisconnectCard(model,p)
        if (compact) FreeCard(model, p, onFree)
    }

    // Keep the action in reach on tall screens. In landscape or with large text it scrolls with the other settings.
    if (!compact) FreeCard(model, p, onFree, Modifier.padding(horizontal = 16.dp).padding(top = 8.dp, bottom = 14.dp))
}

@Composable
private fun DisconnectCard(model: Model, p: Palette) {
    val scope = rememberCoroutineScope()
    var confirm by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    Card(p) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Txt(model.settings.server,p,15f,p.muted)
            if (confirm) {
                Txt("Dieses Telefon trennen?",p,18f,weight=FontWeight.SemiBold)
                Txt("Sicherungen auf dem Telefon bleiben erhalten. Die Übertragung endet und die Ordnerauswahl wird gelöscht. Beim nächsten Verbinden wählst du neu.",p,15f)
                Txt("Wenn du den Server noch erreichst, entferne das Telefon dort auch unter Geräte und melde dich im Browser ab.",p,14f,p.muted)
                PillButton("Verbindung trennen",p,enabled=!busy && !model.freeing) {
                    busy = true
                    scope.launch { model.unpair() }
                }
            }
            Txt(if (confirm) "Abbrechen" else "Dieses Telefon trennen",p,15f,p.water,FontWeight.SemiBold,
                modifier=Modifier.clickable(enabled=!busy && !model.freeing,role=Role.Button) { confirm = !confirm }.padding(vertical=12.dp))
        }
    }
}

@Composable
private fun FreeCard(model: Model, p: Palette, onFree: (Model) -> kotlin.Unit, modifier: Modifier = Modifier) {
    val s = model.status
    val ctx = LocalContext.current
    Card(p, modifier, fill = p.waterSoft, bordered = false) {
      Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        val msg = model.message
        val checking = model.progress
        if (checking != null) Txt("Originale auf Telefon und Server prüfen · ${checking.first} von ${checking.second}",p,15f,lineHeight=1.4f)
        else if (msg != null) Txt(stringResource(msg), p, 15f, lineHeight = 1.4f)
        else if (s.freeCount > 0) {
            val bold = kinds(s.freePhotos, s.freeVideos)
            val full = pluralStringResource(R.plurals.frei_text, s.freeCount, bold, Formatter.formatFileSize(ctx, s.freeBytes))
            val at = full.indexOf(bold)
            Text2(buildAnnotatedString {
                if (at >= 0) { append(full.substring(0, at)); withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(bold) }; append(full.substring(at + bold.length)) } else append(full)
            }, p)
        } else Txt(stringResource(R.string.frei_leer), p, 15f, lineHeight = 1.4f)
        PillButton(if (checking != null) "Prüfung abbrechen" else stringResource(R.string.platz_freigeben), p,
            enabled = checking != null || s.freeCount > 0 && !model.freeing) { model.message = null; onFree(model) }
      }
    }
}

@Composable
fun PhotoReviewDialog(model: Model, p: Palette, check: CheckedPhotos, proceed: (Boolean) -> kotlin.Unit) {
    val result = check.review
    val single = result.files.size - result.secondary.size
    var includeSingle by remember(check) { mutableStateOf(false) }
    val chosen = result.selected(includeSingle)
    val size = Formatter.formatFileSize(LocalContext.current,chosen.sumOf { it.size })
    LaunchedEffect(check) {
        kotlinx.coroutines.delay((check.expires - android.os.SystemClock.elapsedRealtime()).coerceAtLeast(0))
        if (model.review === check) {
            model.cancelReview()
            model.message = R.string.frei_erneut
        }
    }
    androidx.compose.ui.window.Dialog(onDismissRequest=model::cancelReview) {
        CompositionLocalProvider(LocalStyle provides model.style) {
            Card(p) {
                Column(Modifier.verticalScroll(rememberScrollState()).padding(18.dp),verticalArrangement=Arrangement.spacedBy(12.dp)) {
                    Txt("Platz freigeben",p,25f,display=true)
                    Txt("Geprüft auf diesem Telefon und auf ${model.settings.server}",p,14f,p.muted)
                    Txt("Identische Originale · ${num(result.files.size)} von ${num(result.examined)} geprüft",p,16f)
                    Txt("Auf einem Mac in den letzten 30 Tagen bestätigt · ${num(result.secondary.size)}",p,15f)
                    if (single > 0) {
                        Txt("Ohne aktuelle Mac-Bestätigung · ${num(single)}. Nach dem Löschen bleibt womöglich nur die Kopie auf dem Server.",p,15f,weight=FontWeight.SemiBold)
                        SwitchRow("Auch diese auswählen",null,includeSingle,p,true) { includeSingle = it }
                    }
                    Txt("Kopien auf Android zählen hier nicht mit. Es könnte dasselbe Telefon sein.",p,14f,p.muted)
                    Txt("Monet prüft die Auswahl erneut. Android fragt vor dem Löschen auf diesem Telefon noch einmal nach.",p,14f,p.muted)
                    PillButton("Weiter · ${chosen.size} · $size",p,enabled=chosen.isNotEmpty()) { proceed(includeSingle) }
                    Txt("Abbrechen",p,15f,p.water,FontWeight.SemiBold,modifier=Modifier.clickable(role=Role.Button) {
                        model.cancelReview()
                    }.padding(vertical=12.dp))
                }
            }
        }
    }
}

@Composable
private fun Text2(text: AnnotatedString, p: Palette) =
    BasicText(text, style = TextStyle(color = p.ink, fontSize = 15.sp, lineHeight = 21.sp))

@Composable
private fun subtitle(last: Long, now: Long, s: Status): String {
    val a = ago(last, now)
    val head = when (a.unit) {
        AgoUnit.Never -> return stringResource(R.string.noch_nie)
        AgoUnit.Now -> stringResource(R.string.zuletzt_jetzt)
        AgoUnit.Minutes -> pluralStringResource(R.plurals.zuletzt_min, a.n, word(a.n))
        AgoUnit.Hours -> pluralStringResource(R.plurals.zuletzt_std, a.n, word(a.n))
        AgoUnit.Days -> pluralStringResource(R.plurals.zuletzt_tage, a.n, word(a.n))
    }
    val fotos = if (s.todayPhotos > 0) pluralStringResource(R.plurals.heute_fotos, s.todayPhotos, word(s.todayPhotos)) else null
    val videos = if (s.todayVideos > 0) pluralStringResource(R.plurals.heute_videos, s.todayVideos, word(s.todayVideos)) else null
    val today = when {
        fotos != null && videos != null -> stringResource(R.string.heute_beides, fotos, videos)
        fotos != null -> stringResource(R.string.heute_eins, fotos)
        videos != null -> stringResource(R.string.heute_eins, videos)
        else -> stringResource(R.string.heute_nichts)
    }
    return "$head $today"
}

@Composable
private fun QueueCard(model: Model, p: Palette, s: Status, running: Boolean) {
    val ctx = LocalContext.current
    Card(p) {
        Row(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy((-10).dp)) {
                s.waiting.take(3).forEach { l -> Thumb(l, p, Modifier) }
            }
            Column(Modifier.weight(1f)) {
                val n = word(s.pending)
                Txt(when {
                    running -> stringResource(R.string.queue_laeuft)
                    model.wifiOnly && !s.unmetered -> pluralStringResource(R.plurals.warten_wlan, s.pending, cap(n))
                    model.chargingOnly && !s.charging -> pluralStringResource(R.plurals.warten_strom, s.pending, cap(n))
                    else -> pluralStringResource(R.plurals.warten_sonst, s.pending, cap(n))
                }, p, weight = FontWeight.SemiBold, lineHeight = 1.3f)
                if (model.wifiOnly || model.chargingOnly) {
                    Txt(stringResource(R.string.jetzt_mobil), p, 14f, p.water, FontWeight.SemiBold, lineHeight = 1.3f,
                        modifier = Modifier.clickable(role = Role.Button) { dev.kaleve.monet.work.Scheduler.sendOverMobile(ctx) }.padding(vertical = 10.dp))
                }
            }
        }
    }
}

@Composable
private fun Thumb(l: Local, p: Palette, modifier: Modifier) {
    val ctx = LocalContext.current
    var bmp by remember(l.id) { mutableStateOf<Bitmap?>(null) }
    LaunchedEffect(l.id) {
        bmp = withContextIO { try { ctx.contentResolver.loadThumbnail(Media.uriOf(l), Size(120, 120), null) } catch (_: Exception) { null } }
    }
    val shape = LocalStyle.current.shape(8.dp)
    Box(modifier.size(40.dp).clip(shape).background(p.surface3).border(2.dp, p.surface, shape)) {
        bmp?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = androidx.compose.ui.layout.ContentScale.Crop) }
    }
}

private suspend fun <T> withContextIO(block: () -> T): T = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { block() }
