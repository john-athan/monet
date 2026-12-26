package dev.kaleve.monet.ui

import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.graphics.text.LineBreaker
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.Layout
import android.text.TextUtils
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.roundToInt

/** ARGB as an Int; the generated [Styles] write colours as Color(0xAARRGGBB). */
typealias Color = Int
fun Color(argb: Long): Color = argb.toInt()
const val WHITE: Color = -1
fun Color.alpha(a: Float): Color = (this and 0xFFFFFF) or ((a * 255).roundToInt() shl 24)

const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT
const val MEDIUM = 500
const val SEMIBOLD = 600

fun Context.dp(v: Float): Int = (v * resources.displayMetrics.density).roundToInt()
fun Context.dp(v: Int): Int = dp(v.toFloat())
fun Context.sp(v: Float): Float = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, v, resources.displayMetrics)

/**
 * The views of one screen in one style and light, with what keeps them current. A view is built once; [bind] registers
 * how it follows the state, [render] runs that again. Only [slot] replaces views, and only when its key changes.
 */
class Scope(val ctx: Context, val p: Palette, val style: Style) {
    private val binders = ArrayList<() -> kotlin.Unit>()

    fun bind(follow: () -> kotlin.Unit) { binders += follow; follow() }
    fun render() { for (i in binders.indices) binders[i]() }

    /** A column that is built again whenever [key] changes, and gone while it holds nothing. */
    fun <K> slot(gap: Float = 0f, key: () -> K, build: Scope.(LinearLayout, K) -> kotlin.Unit): LinearLayout {
        val box = column(gap)
        var last: Any? = Unset
        var child: Scope? = null
        bind {
            val k = key()
            if (k != last) {
                last = k
                box.removeAllViews()
                child = Scope(ctx, p, style).also { it.build(box, k) }
                box.visibility = if (box.childCount == 0) View.GONE else View.VISIBLE
            } else child?.render()
        }
        return box
    }

    private object Unset

    // ---- layout

    fun column(gap: Float = 0f): LinearLayout = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL; spaced(gap) }
    fun row(gap: Float = 0f): LinearLayout = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; spaced(gap) }

    private fun LinearLayout.spaced(gap: Float) {
        if (gap == 0f) return
        dividerDrawable = GradientDrawable().apply { setSize(context.dp(gap), context.dp(gap)) }
        showDividers = LinearLayout.SHOW_DIVIDER_MIDDLE
    }

    // ---- text

    fun text(size: Float = 15f, color: Color = p.ink, weight: Int = 400, display: Boolean = false,
             lineHeight: Float = 1.45f, view: TextView = TextView(ctx)): TextView = view.apply {
        includeFontPadding = false
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        setTextColor(color)
        typeface = Typeface.create(if (display) Typeface.SERIF else Typeface.DEFAULT, weight, display && style.italic)
        letterSpacing = if (display) style.tracking else 0f
        breakStrategy = LineBreaker.BREAK_STRATEGY_SIMPLE
        hyphenationFrequency = Layout.HYPHENATION_FREQUENCY_NONE
        // Between the lines only: a single line is as high as the font, as the screens were laid out.
        setLineSpacing(textSize * lineHeight - paint.getFontMetricsInt(null), 1f)  // of the scaled size, not sp: large fonts scale unevenly
    }

    fun label(s: CharSequence, size: Float = 15f, color: Color = p.ink, weight: Int = 400, display: Boolean = false,
              lineHeight: Float = 1.45f): TextView = text(size, color, weight, display, lineHeight).also { it.say(s) }

    /** A line of text that follows the state; gone while there is nothing to say. */
    fun live(view: TextView, value: () -> CharSequence?): TextView {
        bind { val s = value(); view.visibility = if (s == null) View.GONE else View.VISIBLE; if (s != null) view.say(s) }
        return view
    }

    /** A tappable line, as the screens use for everything that is not the one main action. */
    fun link(text: String, size: Float = 15f, padding: Float = 12f, lineHeight: Float = 1.45f, action: () -> kotlin.Unit): TextView =
        label(text, size, p.water, SEMIBOLD, lineHeight = lineHeight).apply {
            setPadding(0, ctx.dp(padding), 0, ctx.dp(padding))
            tappable(this, "android.widget.Button") { action() }
        }

    // ---- surfaces

    fun rounded(radius: Float, fill: Color, stroke: Color? = null, width: Float = 1f) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = corner(radius)
        if (stroke != null) setStroke(ctx.dp(width), stroke)
    }

    /** Rounded only for Pebble: the other styles cut every control square. */
    fun corner(radius: Float): Float = if (style.card == CardShape.Pebble) ctx.dp(radius).toFloat() else 0f

    fun card(fill: Color = p.surface, bordered: Boolean = true): LinearLayout = column().apply {
        when (style.card) {
            CardShape.Pebble -> {
                background = rounded(18f, fill, p.rule.takeIf { bordered })
                clipToOutline = true
            }
            // The shadow is drawn 3 dp outside, so the card leaves that room on the right and bottom.
            CardShape.Engraving -> {
                background = Engraving(fill, p.paperLine, ctx.dp(3), ctx.dp(1))
                setPadding(0, 0, ctx.dp(3), ctx.dp(3))
            }
            // Double frame: ink line, 3 dp of surface, rule line.
            CardShape.Frame -> {
                background = DoubleFrame(fill, p.ink, p.rule, ctx.dp(1), ctx.dp(5))
                setPadding(ctx.dp(6), ctx.dp(6), ctx.dp(6), ctx.dp(6))
            }
        }
    }

    // ---- controls

    /** Darkens while pressed or focused and says what it is to a screen reader. */
    fun tappable(view: View, role: String, action: () -> kotlin.Unit) {
        view.foreground = StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_pressed), ColorDrawable(0x4D000000))
            addState(intArrayOf(android.R.attr.state_focused), ColorDrawable(0x1A000000))
        }
        view.setOnClickListener { action() }
        view.isFocusable = true
        view.accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = role
            }
        }
    }

    fun switchRow(title: String, sub: String?, on: () -> Boolean, first: Boolean, change: (Boolean) -> kotlin.Unit): View {
        val toggle = Toggle(ctx, p)
        val line = row(12f).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = ctx.dp(56)
            setPadding(ctx.dp(16), ctx.dp(10), ctx.dp(16), ctx.dp(10))
            if (!first) background = TopRule(p.rule, ctx.dp(16), ctx.dp(1))
        }
        val words = column().apply {
            addView(label(title, weight = MEDIUM))
            if (sub != null) addView(label(sub, 13f, p.muted))
        }
        line.addView(words, LinearLayout.LayoutParams(0, WRAP, 1f))
        line.addView(toggle, ctx.dp(46), ctx.dp(28))
        tappable(line, "android.widget.Switch") { change(!toggle.on) }
        line.isScreenReaderFocusable = true
        line.accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = "android.widget.Switch"
                info.isCheckable = true
                info.checked = if (toggle.on) AccessibilityNodeInfo.CHECKED_STATE_TRUE else AccessibilityNodeInfo.CHECKED_STATE_FALSE
            }
        }
        bind {
            val now = on()
            if (toggle.on != now) {
                toggle.on = now
                line.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent.TYPE_VIEW_CLICKED)
            }
        }
        return line
    }

    fun pill(text: () -> String, enabled: () -> Boolean = { true }, action: () -> kotlin.Unit): TextView {
        val button = text(16f, p.onInk, SEMIBOLD).apply {
            gravity = Gravity.CENTER
            minHeight = ctx.dp(50)
            setPadding(ctx.dp(16), ctx.dp(10), ctx.dp(16), ctx.dp(10))
            tappable(this, "android.widget.Button") { action() }
            clipToOutline = true
        }
        var last: Boolean? = null
        bind {
            val on = enabled()
            if (on != last) {
                last = on
                button.isEnabled = on
                button.background = rounded(25f, if (on) p.ink else p.surface3)
                button.setTextColor(if (on) p.onInk else p.muted)
            }
            button.say(text())
        }
        return button
    }

    /** Title with the style's underline behind it. */
    fun dabTitle(text: () -> String): TextView {
        val title = text(33f, p.ink, display = true, lineHeight = 38f / 33f, view = DabTitle(ctx, p, style.underline))
        title.setPadding(0, 0, 0, ctx.dp(9))
        title.isAccessibilityHeading = true
        bind { title.say(text()) }
        return title
    }

    /**
     * A labelled text field. [code] is the pairing code: letters and digits, shown in capitals as ABCD-EFGH while the
     * value handed to [changed] stays without the dash.
     */
    fun field(label: String, value: String, input: Int, ime: Int, code: Boolean = false, enabled: () -> Boolean = { true },
              focus: (Boolean) -> kotlin.Unit = {}, changed: (String) -> kotlin.Unit): View {
        val name = label(label, 14f, p.ink, MEDIUM)
        val box = EditText(ctx)
        box.apply {
            id = View.generateViewId()
            includeFontPadding = false
            inputType = input
            imeOptions = ime or EditorInfo.IME_FLAG_NO_EXTRACT_UI
            isSingleLine = true
            gravity = Gravity.CENTER_VERTICAL
            minHeight = ctx.dp(54)
            setTextColor(p.ink)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, if (code) 20f else 16f)
            typeface = if (code) Typeface.MONOSPACE else Typeface.DEFAULT
            letterSpacing = if (code) 3f / 20f else 0f
            highlightColor = p.water.alpha(.4f)
            textCursorDrawable = GradientDrawable().apply { setSize(ctx.dp(2), 0); setColor(p.water) }
            textSelectHandle?.mutate()?.let { it.setTint(p.water); setTextSelectHandle(it) }
            isSaveEnabled = false
        }
        fun frame(focused: Boolean) {
            box.background = rounded(12f, p.surface, if (focused) p.water else p.rule, if (focused) 2f else 1f)
            box.setPadding(ctx.dp(16), ctx.dp(10), ctx.dp(16), ctx.dp(10))
            name.setTextColor(if (focused) p.water else p.ink)
        }
        frame(false)
        box.setText(if (code) shown(value) else value)
        box.setOnFocusChangeListener { _, has -> frame(has); focus(has) }
        box.addTextChangedListener(if (code) CodeWatcher(changed) else object : Watcher() {
            override fun afterTextChanged(s: Editable) = changed(s.toString())
        })
        name.labelFor = box.id
        bind { val on = enabled(); if (box.isEnabled != on) box.isEnabled = on }
        return column(7f).apply { addView(name); addView(box, MATCH, WRAP) }
    }

    private abstract class Watcher : TextWatcher {
        override fun beforeTextChanged(s: CharSequence, start: Int, count: Int, after: Int) {}
        override fun onTextChanged(s: CharSequence, start: Int, before: Int, count: Int) {}
    }

    /** Accepts a pasted code with or without separators; the dash is only on screen. */
    private class CodeWatcher(private val changed: (String) -> kotlin.Unit) : Watcher() {
        private var own = false
        private var dashGone = -1
        override fun beforeTextChanged(s: CharSequence, start: Int, count: Int, after: Int) {
            dashGone = if (!own && count == 1 && after == 0 && s[start] == '-') start else -1
        }
        override fun afterTextChanged(s: Editable) {
            if (own) return
            own = true
            // deleting the dash deletes the character before it, or the dash would only come back
            if (dashGone > 0 && s.length >= dashGone) s.delete(dashGone - 1, dashGone)
            val cursor = android.text.Selection.getSelectionEnd(s).coerceAtLeast(0)
            val before = plain(s.subSequence(0, cursor).toString()).length
            val code = plain(s.toString())
            val text = shown(code)
            if (s.toString() != text) {
                s.filters = arrayOf<InputFilter>()
                s.replace(0, s.length, text)
                android.text.Selection.setSelection(s, (if (before > 4) before + 1 else before).coerceAtMost(s.length))
            }
            own = false
            changed(code)
        }
    }

    private companion object {
        fun plain(s: String) = s.filter { it.code < 128 && it.isLetterOrDigit() }.take(8)
        fun shown(s: String) = plain(s).uppercase().let { if (it.length > 4) it.substring(0, 4) + "-" + it.substring(4) else it }
    }
}

/** Sets the text; does nothing when it already says this. */
fun TextView.say(s: CharSequence) {
    if (!TextUtils.equals(text, s)) text = s
}

/** 46 by 28 dp of track and thumb; the row around it is what is tapped and read out. */
class Toggle(ctx: Context, private val p: Palette) : View(ctx) {
    var on = false
        set(v) { field = v; invalidate() }
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }

    override fun onDraw(canvas: Canvas) {
        val d = resources.displayMetrics.density
        paint.color = if (on) p.water else p.muted.alpha(.72f)
        canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), 14 * d, 14 * d, paint)
        paint.color = if (on) p.onInk else p.surface
        canvas.drawCircle((if (on) 32 else 14) * d, 14 * d, 11 * d, paint)
    }
}

/** Draw headings with the system serif and the library's slant and letter spacing, the style's mark under them. */
private class DabTitle(ctx: Context, private val p: Palette, private val underline: Underline) : TextView(ctx) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)

    override fun onDraw(canvas: Canvas) {
        when (underline) {
            Underline.Dabs -> dabs(canvas)
            Underline.Rubbing -> rubbing(canvas)
            Underline.Sky -> sky(canvas)
        }
        super.onDraw(canvas)
    }

    private fun dabs(c: Canvas) {
        val d = resources.displayMetrics.density
        val h = height.toFloat()
        val w = minOf(width * .68f, 112f * d)
        fun dab(angle: Float, px: Float, x: Float, y: Float, wide: Float, high: Float, round: Float, color: Int) {
            c.save()
            c.rotate(angle, px, h - 4 * d)
            paint.color = color
            c.drawRoundRect(x, y, x + wide, y + high, round, round, paint)
            c.restore()
        }
        dab(-1.6f, w / 2, 0f, h - 6 * d, w * .86f, 5 * d, 3 * d, p.water.alpha(.8f))
        dab(2f, w * .75f, w * .65f, h - 5 * d, w * .35f, 4 * d, 2 * d, p.atelier.alpha(.55f))
    }

    /** A strip of torn paper with grain lines, like a pencil rubbing over wood. The ragged edges come from a fixed pattern, so nothing moves between frames. */
    private fun rubbing(c: Canvas) {
        val d = resources.displayMetrics.density
        val w = minOf(width * .72f, 122 * d); val top = height - 8 * d; val h = 8 * d
        val step = 6 * d; val n = (w / step).toInt()
        fun jitter(i: Int) = ((i * 7 + 3) % 5 - 2) * .4f * d
        val torn = Path().apply {
            moveTo(0f, top + jitter(0))
            for (i in 1..n) lineTo(i * step, top + jitter(i))
            lineTo(w, top + h + jitter(n + 1))
            for (i in n downTo 0) lineTo(i * step, top + h + jitter(i + 2))
            close()
        }
        // Wood at full strength would swallow the dark title text, so it is laid on thin.
        paint.color = p.wood.alpha(.6f)
        c.drawPath(torn, paint)
        paint.color = p.scratch
        paint.strokeWidth = .8f * d
        for (k in 0 until 4) {
            val y = top + h * (k + 1) / 5f
            c.drawLine((k * 11 % 7 + 2) * d, y, w - (k * 13 % 9 + 2) * d, y, paint)
        }
    }

    /** A strip of sky with three small clouds and a hairline outline. */
    private fun sky(c: Canvas) {
        val d = resources.displayMetrics.density
        val w = minOf(width * .72f, 122 * d); val top = height - 8 * d; val h = 8 * d
        paint.shader = LinearGradient(0f, top, 0f, top + h, p.skyTop, p.skyLow, Shader.TileMode.CLAMP)
        paint.color = WHITE
        c.drawRect(0f, top, w, top + h, paint)
        paint.shader = null
        for ((cx, cy, r) in listOf(Triple(40f, 8f, 1f), Triple(120f, 6f, 1.2f), Triple(190f, 9f, .9f))) {
            val x = cx * w / 234f; val y = top + cy * h / 14f; val u = r * d * .63f
            fun puff(dx: Float, dy: Float, rx: Float, ry: Float, color: Int) {
                paint.color = color
                c.drawOval(x + (dx - rx) * u, y + (dy - ry) * u, x + (dx + rx) * u, y + (dy + ry) * u, paint)
            }
            puff(0f, 1.2f, 9f, 2.4f, p.cloudShade)
            puff(0f, 0f, 8f, 2.6f, p.cloud); puff(-3f, -1.6f, 3.6f, 2.8f, p.cloud); puff(2.5f, -2f, 4.2f, 3.2f, p.cloud)
        }
        paint.color = p.ink
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = d
        c.drawRect(0f, top, w, top + h, paint)
        paint.style = Paint.Style.FILL
    }
}

private abstract class Painted : Drawable() {
    protected val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(filter: ColorFilter?) {}
    @Deprecated("") override fun getOpacity() = PixelFormat.TRANSLUCENT

    protected fun frame(c: Canvas, r: Rect, inset: Int, color: Int, width: Int) {
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = width.toFloat()
        paint.color = color
        val half = inset + width / 2f
        c.drawRect(RectF(r.left + half, r.top + half, r.right - half, r.bottom - half), paint)
        paint.style = Paint.Style.FILL
    }
}

private class Engraving(private val fill: Int, private val line: Int, private val shadow: Int, private val width: Int) : Painted() {
    // getPadding stays empty: the card sets its own padding
    override fun draw(canvas: Canvas) {
        val b = bounds
        val face = Rect(b.left, b.top, b.right - shadow, b.bottom - shadow)
        paint.color = 0x1A000000
        canvas.drawRect((face.left + shadow).toFloat(), (face.top + shadow).toFloat(), b.right.toFloat(), b.bottom.toFloat(), paint)
        paint.color = fill
        canvas.drawRect(face, paint)
        frame(canvas, face, 0, line, width)
    }
}

private class DoubleFrame(private val fill: Int, private val ink: Int, private val rule: Int, private val width: Int, private val inner: Int) : Painted() {
    override fun draw(canvas: Canvas) {
        paint.color = fill
        canvas.drawRect(bounds, paint)
        frame(canvas, bounds, 0, ink, width)
        frame(canvas, bounds, inner, rule, width)
    }
}

/** The hairline between two rows of one card. */
private class TopRule(private val color: Int, private val inset: Int, private val width: Int) : Painted() {
    override fun draw(canvas: Canvas) {
        paint.color = color
        canvas.drawRect((bounds.left + inset).toFloat(), bounds.top - width / 2f, (bounds.right - inset).toFloat(), bounds.top + width / 2f, paint)
    }
}

/** A column that never gets wider than [max] pixels and sits in the middle. */
class Centered(ctx: Context, private val max: Int) : FrameLayout(ctx) {
    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val child = getChildAt(0) ?: return super.onMeasure(widthSpec, heightSpec)
        val width = MeasureSpec.getSize(widthSpec)
        val inner = minOf(max, width - paddingLeft - paddingRight)
        val height = MeasureSpec.getSize(heightSpec)
        child.measure(MeasureSpec.makeMeasureSpec(inner, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(maxOf(0, height - paddingTop - paddingBottom), MeasureSpec.EXACTLY))
        setMeasuredDimension(width, height)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val child = getChildAt(0) ?: return
        val x = paddingLeft + (r - l - paddingLeft - paddingRight - child.measuredWidth) / 2
        child.layout(x, paddingTop, x + child.measuredWidth, paddingTop + child.measuredHeight)
    }
}

/** Hints for the on-screen keyboard. */
object Keyboard {
    const val URL = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
    const val CODE = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    const val SEARCH = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    const val NEXT = EditorInfo.IME_ACTION_NEXT
    const val DONE = EditorInfo.IME_ACTION_DONE
    const val ASCII_DONE = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_FORCE_ASCII
}

fun tint(color: Int): ColorStateList = ColorStateList.valueOf(color)
