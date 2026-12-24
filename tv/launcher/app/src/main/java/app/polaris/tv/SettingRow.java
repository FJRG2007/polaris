package app.polaris.tv;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.TextPaint;
import android.text.TextUtils;
import android.text.style.ForegroundColorSpan;
import android.text.style.RelativeSizeSpan;
import android.util.AttributeSet;
import android.view.View;
import android.widget.TextView;

/**
 * One row of Launcher settings: its name, an optional line under it, and at the far end what it is set to - a
 * value, a switch, or an arrow when it opens something. Focused, it turns white with dark text, like Home's pills.
 */
public final class SettingRow extends TextView {

    private final float density;
    private final TextPaint valuePaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    private final Paint shape = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF track = new RectF();
    private final Path arrow = new Path();
    private int endPadding = -1;
    private CharSequence name = "";
    private CharSequence note = "";
    private String value = "";
    private String fitted = "";
    /** A switch's state; null when the row is not one. */
    private Boolean on;
    private boolean opens;

    public SettingRow(Context context) {
        this(context, null);
    }

    public SettingRow(Context context, AttributeSet attrs) {
        super(context, attrs);
        density = getResources().getDisplayMetrics().density;
        valuePaint.setTextSize(15 * getResources().getDisplayMetrics().scaledDensity);
        valuePaint.setTypeface(UiFont.get(context, R.string.font_regular));
        name = getText();
    }

    /** The row's name, and a line under it when {@code under} is not empty. */
    void name(CharSequence title, CharSequence under) {
        name = title;
        note = under == null ? "" : under;
        write();
    }

    /** What the row is set to, at its far end, with the arrow that says it opens a choice. */
    void value(String text) {
        value = text == null ? "" : text;
        opens = true;
        on = null;
        measureEnd();
    }

    /** The row is a switch. */
    void on(boolean state) {
        on = state;
        measureEnd();
    }

    private void write() {
        if (note.length() == 0) {
            setText(name);
        } else {
            SpannableStringBuilder both = new SpannableStringBuilder(name).append("\n").append(note);
            int from = name.length() + 1;
            both.setSpan(new RelativeSizeSpan(0.76f), from, both.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            both.setSpan(new ForegroundColorSpan(isFocused() ? 0xB3101419 : 0x99FFFFFF), from, both.length(),
                    Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
            setText(both);
        }
        describe();
    }

    private void describe() {
        String state = on == null ? value : getResources().getString(on ? R.string.on : R.string.off);
        setContentDescription(state.isEmpty() ? getText() : getText() + ", " + state);
    }

    private void measureEnd() {
        if (endPadding < 0) endPadding = getPaddingEnd();
        float room = 0;
        if (on != null) {
            room = 58 * density;
        } else if (opens) {
            // The value takes at most half the row; the name keeps the rest and wraps.
            float most = Math.max(80 * density, getWidth() * 0.5f);
            fitted = TextUtils.ellipsize(value, valuePaint, most, TextUtils.TruncateAt.END).toString();
            room = 26 * density + (fitted.isEmpty() ? 0 : valuePaint.measureText(fitted) + 12 * density);
        }
        setPaddingRelative(getPaddingStart(), getPaddingTop(), endPadding + Math.round(room), getPaddingBottom());
        describe();
        invalidate();
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldW, int oldH) {
        super.onSizeChanged(w, h, oldW, oldH);
        // A new width changes how much of the value fits; a layout asked for inside this one is dropped.
        if (w != oldW && opens) post(this::measureEnd);
    }

    @Override
    protected void onFocusChanged(boolean focused, int direction, Rect previous) {
        super.onFocusChanged(focused, direction, previous);
        if (note != null && note.length() > 0) write();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        if (on == null && !opens && !isSelected()) return;
        if (endPadding < 0) endPadding = getPaddingEnd();
        boolean rtl = getLayoutDirection() == View.LAYOUT_DIRECTION_RTL;
        float mid = getHeight() / 2f;
        float edge = rtl ? endPadding : getWidth() - endPadding;
        int away = rtl ? 1 : -1;
        if (on != null) {
            float w = 42 * density, h = 24 * density;
            float from = rtl ? edge : edge - w;
            track.set(from, mid - h / 2, from + w, mid + h / 2);
            shape.setStyle(Paint.Style.FILL);
            shape.setColor(on ? 0xFF7C4DFF : isFocused() ? 0x59101419 : 0x40FFFFFF);
            canvas.drawRoundRect(track, h / 2, h / 2, shape);
            shape.setColor(0xFFFFFFFF);
            boolean atRight = on != rtl;
            canvas.drawCircle(atRight ? track.right - h / 2 : track.left + h / 2, mid, h / 2 - 3 * density, shape);
            return;
        }
        int ink = isFocused() ? 0xB3101419 : 0x99FFFFFF;
        shape.setStyle(Paint.Style.STROKE);
        shape.setStrokeWidth(1.8f * density);
        shape.setStrokeCap(Paint.Cap.ROUND);
        shape.setStrokeJoin(Paint.Join.ROUND);
        shape.setColor(ink);
        float reach = 5 * density;
        arrow.rewind();
        if (!opens) {
            float end = rtl ? edge + 15 * density : edge;
            arrow.moveTo(end - 15 * density, mid);
            arrow.lineTo(end - 10 * density, mid + reach);
            arrow.lineTo(end, mid - reach);
            shape.setColor(isFocused() ? 0xFF101419 : 0xFFFFFFFF);
            canvas.drawPath(arrow, shape);
            return;
        }
        arrow.moveTo(edge + away * reach, mid - reach);
        arrow.lineTo(edge, mid);
        arrow.lineTo(edge + away * reach, mid + reach);
        canvas.drawPath(arrow, shape);
        if (fitted.isEmpty()) return;
        valuePaint.setColor(ink);
        valuePaint.setTextAlign(rtl ? Paint.Align.LEFT : Paint.Align.RIGHT);
        canvas.drawText(fitted, edge + away * 18 * density,
                mid - (valuePaint.ascent() + valuePaint.descent()) / 2, valuePaint);
    }
}
