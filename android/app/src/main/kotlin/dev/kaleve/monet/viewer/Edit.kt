package dev.kaleve.monet.viewer

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

// The pure part of "Editing" in app/docs/viewer.md: names, parsing, the picture maths. No android.* types.

object Msg {
    const val CONFLICT = "Die Datei wurde inzwischen geändert."
    const val NEEDS_FOLDER = "Dafür braucht Monet den Ordner."
    const val NAME_TAKEN = "Diesen Namen gibt es hier schon."
    const val BAD_NAME = "Dieser Name geht nicht."
    const val FAILED = "Das hat nicht geklappt."
    const val BAD_IMAGE = "Dieses Bild lässt sich so nicht sichern."
    const val TOO_BIG = "Dieses Bild ist zu groß zum Bearbeiten."
}

/** "Bild.final.jpg" is ("Bild.final", ".jpg"); a name with no dot, or only a leading one (".bashrc"), has no extension. */
fun splitName(name: String): Pair<String, String> {
    val dot = name.lastIndexOf('.')
    return if (dot <= 0 || dot == name.length - 1) name to "" else name.substring(0, dot) to name.substring(dot)
}

/** [name] itself when free, else "<stem> 2.<ext>", "<stem> 3.<ext>": a copy never overwrites. */
fun numberedName(name: String, taken: (String) -> Boolean): String {
    if (!taken(name)) return name
    val (stem, ext) = splitName(name)
    var n = 2
    while (taken("$stem $n$ext")) n++
    return "$stem $n$ext"
}

/** "<stem> Kopie.<ext>", then "<stem> Kopie 2.<ext>", "<stem> Kopie 3.<ext>". */
fun duplicateName(name: String, taken: (String) -> Boolean): String {
    val (stem, ext) = splitName(name)
    return numberedName("$stem Kopie$ext", taken)
}

/** A name a provider can take: not empty, not a path, not "." or "..". */
fun validName(name: String): Boolean = name.isNotBlank() && name != "." && name != ".." && '/' !in name && '\u0000' !in name

/** The file moved on disk since the page read it. Both values as the row reports them (mtime in ms). */
fun changedOnDisk(sizeSeen: Long, mtimeSeen: Long, sizeNow: Long, mtimeNow: Long): Boolean = sizeSeen != sizeNow || mtimeSeen != mtimeNow

// ---- /act/imagesave

data class Crop(val x: Double, val y: Double, val w: Double, val h: Double)

/** [rot] is 0, 90, 180 or 270 (clockwise), [angle] degrees in -45..45 (clockwise), [max] 0 for "as it is". */
data class ImageSave(val rot: Int, val crop: Crop, val angle: Double, val max: Int, val copy: Boolean)

/** Null when the query is not an image save at all. Out of range crops and angles are held to their range. */
fun parseImageSave(q: Map<String, String>): ImageSave? {
    val rot = (q["rot"] ?: "0").toIntOrNull() ?: return null
    if (rot % 90 != 0) return null
    val angle = (q["angle"] ?: "0").toDoubleOrNull()?.takeIf { it.isFinite() } ?: return null
    val max = (q["max"] ?: "0").toIntOrNull() ?: return null
    val c = (q["crop"] ?: "0,0,1,1").split(',').map { it.trim().toDoubleOrNull()?.takeIf { v -> v.isFinite() } ?: return null }
    if (c.size != 4) return null
    val x = c[0].coerceIn(0.0, 1.0); val y = c[1].coerceIn(0.0, 1.0)
    val w = min(c[2], 1.0 - x); val h = min(c[3], 1.0 - y)
    if (w <= 1e-6 || h <= 1e-6) return null
    return ImageSave(((rot % 360) + 360) % 360, Crop(x, y, w, h), angle.coerceIn(-45.0, 45.0), max.coerceAtLeast(0), q["copy"] == "1")
}

/**
 * Straightening a w x h picture by [angleDeg] leaves empty corners. The largest axis-aligned rectangle of the same aspect
 * ratio, centred, that has none is s * (w x h). Its corners (+-s*w/2, +-s*h/2), turned back by the angle a, must lie in
 * the original rectangle:  s*(w*cos a + h*sin a) <= w  and  s*(w*sin a + h*cos a) <= h.
 * The tighter of the two is the one with the larger of h/w and w/h, so
 *   s = 1 / (cos|a| + max(w/h, h/w) * sin|a|)
 * (check: a square at 45 degrees gives 1/sqrt 2, the side of the square that fits in its own diamond; a = 0 gives 1).
 * The Mac side uses the same formula.
 */
fun straightScale(w: Double, h: Double, angleDeg: Double): Double {
    val a = Math.toRadians(abs(angleDeg))
    return 1.0 / (cos(a) + max(w / h, h / w) * sin(a))
}

/**
 * Everything the bitmap pass needs. The source's centre goes to the origin, is turned by [degrees] (the quarter turns,
 * then the straightening, both clockwise), scaled by [scale], and moved by ([tx], [ty]) so that the crop's corner lands
 * on the output's. The output is [outW] x [outH].
 */
data class ImagePlan(val outW: Int, val outH: Int, val degrees: Float, val scale: Float, val tx: Float, val ty: Float)

fun planImage(srcW: Int, srcH: Int, p: ImageSave): ImagePlan {
    val quarter = p.rot / 90 % 2 == 1
    val tw = (if (quarter) srcH else srcW).toDouble()
    val th = (if (quarter) srcW else srcH).toDouble()
    val s = straightScale(tw, th, p.angle)
    val fw = tw * s; val fh = th * s                       // the turned and straightened picture
    val cx = p.crop.x * fw; val cy = p.crop.y * fh
    val cw = p.crop.w * fw; val ch = p.crop.h * fh
    val longest = max(cw, ch)
    val k = if (p.max > 0 && longest > p.max) p.max / longest else 1.0
    return ImagePlan(
        max(1, (cw * k).roundToInt()), max(1, (ch * k).roundToInt()),
        (p.rot + p.angle).toFloat(), k.toFloat(), ((fw / 2 - cx) * k).toFloat(), ((fh / 2 - cy) * k).toFloat(),
    )
}

enum class ImgFormat(val mime: String, val ext: String) { JPEG("image/jpeg", ".jpg"), PNG("image/png", ".png") }

/**
 * What an image is written as: jpg and png keep their format; HEIC, WebP, AVIF, GIF, RAW and the rest cannot be written
 * back by the platform (or not without loss of what they are), so they become a new file "<stem>.jpg" (".png" when the
 * picture has alpha). [convert] means a copy is forced and [name] is its name.
 */
data class Target(val format: ImgFormat, val convert: Boolean, val name: String)

fun imageTarget(name: String, hasAlpha: Boolean): Target {
    val (stem, ext) = splitName(name)
    return when (ext.lowercase()) {
        ".jpg", ".jpeg" -> Target(ImgFormat.JPEG, false, name)
        ".png" -> Target(ImgFormat.PNG, false, name)
        else -> (if (hasAlpha) ImgFormat.PNG else ImgFormat.JPEG).let { Target(it, true, stem + it.ext) }
    }
}
