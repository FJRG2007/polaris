package app.polaris.tv;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RadialGradient;
import android.graphics.RectF;
import android.graphics.Shader;
import android.os.SystemClock;
import android.util.AttributeSet;
import android.view.View;

import java.util.Random;

/**
 * The season on Home, behind the tiles: snow falling and a pair of snowmen on the dock in winter, pumpkins on it at
 * Halloween, paper lanterns for the lunar new year. What stands on the dock is drawn once into a picture; only the
 * snow moves, twenty times a second and only while its screen is in front, so a slow TV spends next to nothing on
 * it. With reduced motion or animations off nothing moves.
 */
public final class SeasonSceneView extends View {

    private static final int FLAKES = 46;
    private static final long FRAME_MS = 50;
    private static final int STAND_DP = 130;
    private static final double TAU = 2 * Math.PI;

    private final float density;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final Path path = new Path();
    private final RectF box = new RectF();
    private final float[] x = new float[FLAKES], y = new float[FLAKES], size = new float[FLAKES],
            speed = new float[FLAKES], phase = new float[FLAKES];
    private String festival = "";
    private boolean moving;
    private boolean running;
    /** Where the scene stands: the dock's top edge and its ends. NaN draws the snow alone. */
    private float ground = Float.NaN, left, right;
    /** The lowest edge of what is above the dock (the clock, the buttons): the scene never reaches over it. */
    private float ceiling;
    private Bitmap standing;

    public SeasonSceneView(Context context) {
        this(context, null);
    }

    public SeasonSceneView(Context context, AttributeSet attrs) {
        super(context, attrs);
        density = getResources().getDisplayMetrics().density;
        setFocusable(false);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        Random random = new Random(11);
        for (int i = 0; i < FLAKES; i++) {
            x[i] = (i + random.nextFloat()) / FLAKES;
            y[i] = random.nextFloat();
            size[i] = 1.1f + random.nextFloat() * random.nextFloat() * 3.4f;
            // The bigger flakes are the nearer ones, so they fall faster.
            speed[i] = 0.030f + size[i] * 0.012f;
            phase[i] = random.nextFloat() * (float) TAU;
        }
    }

    /** The look, as {@link Season#on} names it, and whether anything may move. */
    void setSeason(String name, boolean motion) {
        festival = name;
        moving = motion && snows();
        standing = null;
        setVisibility(name.isEmpty() ? GONE : VISIBLE);
        invalidate();
    }

    /**
     * Puts the scene on the dock, whose upper edge is {@code top} in this view, under what ends at {@code above}.
     * Without the room to stand there, the figures fade out and only the snow on the dock stays.
     */
    void standOn(float top, float from, float to, float above) {
        if (top == ground && from == left && to == right && above == ceiling) return;
        ceiling = above;
        if (from != left || to != right) standing = null;
        ground = top;
        left = from;
        right = to;
        invalidate();
    }

    void start() {
        if (running) return;
        running = true;
        invalidate();
    }

    void stop() {
        running = false;
    }

    private boolean snows() {
        return Festival.CHRISTMAS.equals(festival) || Festival.NEW_YEAR.equals(festival);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        if (festival.isEmpty()) return;
        if (!Float.isNaN(ground) && right > left) {
            if (standing == null) standing = drawStanding(Math.round(right - left), Math.round(STAND_DP * density));
            paint.setShader(null);
            float spare = (ground - ceiling) / density - STAND_DP;
            paint.setAlpha(Math.round(255 * Math.max(0f, Math.min(1f, 1 + spare / 30))));
            if (paint.getAlpha() > 0) canvas.drawBitmap(standing, left, ground - standing.getHeight(), paint);
            if (snows() && ground - ceiling > 12 * density) snowBank(canvas, 7 * density);
        }
        if (snows()) snow(canvas, moving ? SystemClock.uptimeMillis() / 1000.0 : 0);
        if (running && moving) postInvalidateDelayed(FRAME_MS);
    }

    /** How far down a flake is, from 0 to 1. In double: a float loses whole frames once a TV has been on for days. */
    static float fallen(float from, float speed, double seconds) {
        return (float) ((from + speed * seconds) % 1);
    }

    private void snow(Canvas canvas, double seconds) {
        float w = getWidth(), h = getHeight();
        fill(0xFFFFFFFF);
        for (int i = 0; i < FLAKES; i++) {
            float at = fallen(y[i], speed[i], seconds);
            float sway = (float) Math.sin(seconds * 0.6 + phase[i]) * 12 * density;
            // Thins out on its way down, so it never sits on what somebody is reading.
            float fade = at < 0.55f ? 1f : Math.max(0f, 1f - (at - 0.55f) / 0.4f);
            paint.setAlpha((int) ((size[i] > 2.4f ? 190 : 130) * fade));
            float cx = x[i] * w + sway, cy = at * h;
            if (size[i] > 2.4f) flake(canvas, cx, cy, size[i] * 2.1f * density, (float) ((seconds * 0.3 + phase[i]) % TAU));
            else canvas.drawCircle(cx, cy, size[i] * density, paint);
        }
    }

    /** Six arms with a small fork on each, turning slowly as it falls. */
    private void flake(Canvas canvas, float cx, float cy, float r, float turn) {
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setStrokeWidth(1.1f * density);
        for (int arm = 0; arm < 6; arm++) {
            double angle = turn + arm * Math.PI / 3;
            float dx = (float) Math.cos(angle), dy = (float) Math.sin(angle);
            canvas.drawLine(cx, cy, cx + dx * r, cy + dy * r, paint);
            for (int side = -1; side <= 1; side += 2) {
                double fork = angle + side * Math.PI / 4;
                canvas.drawLine(cx + dx * r * 0.55f, cy + dy * r * 0.55f, cx + dx * r * 0.55f + (float) Math.cos(fork) * r * 0.32f,
                        cy + dy * r * 0.55f + (float) Math.sin(fork) * r * 0.32f, paint);
            }
        }
        paint.setStyle(Paint.Style.FILL);
    }

    private Bitmap drawStanding(int width, int height) {
        Bitmap picture = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(picture);
        if (Festival.HALLOWEEN.equals(festival)) {
            Bitmap lit = BitmapFactory.decodeResource(getResources(), R.drawable.halloween_pumpkin_lit);
            pumpkin(canvas, lit, width - 150 * density, height, 62);
            pumpkin(canvas, lit, width - 98 * density, height, 44);
        } else if (Festival.LUNAR_NEW_YEAR.equals(festival)) {
            lantern(canvas, width - 190 * density, 40 * density, 23);
            lantern(canvas, width - 128 * density, 58 * density, 28);
            lantern(canvas, width - 66 * density, 36 * density, 21);
        } else if (snows()) {
            float bank = 7 * density;
            snowman(canvas, width - 138 * density, height - bank * 0.6f, density, 0xFFD6336C, 0xFF20242C);
            snowman(canvas, width - 74 * density, height - bank * 0.6f, density * 0.72f, 0xFF2F9E6E, 0xFFB4232F);
        }
        return picture;
    }

    /** Snow settled along the dock's top edge: uneven, and thinner towards its rounded ends. */
    private void snowBank(Canvas canvas, float bank) {
        float height = ground;
        Random random = new Random(5);
        float step = 26 * density, inset = left + 22 * density, end = right - 22 * density;
        path.rewind();
        path.moveTo(inset, height);
        float last = height;
        for (float at = inset; at < end; at += step) {
            float next = Math.min(at + step, end);
            float within = Math.min(1f, Math.max(0f, Math.min(at - inset, end - next) / (90 * density)));
            float top = next >= end ? height : height - bank * (0.35f + 0.65f * within) * (0.75f + random.nextFloat() * 0.5f);
            path.cubicTo(at + step * 0.3f, last, next - step * 0.4f, top, next, top);
            last = top;
        }
        path.lineTo(end, height);
        path.close();
        fill(0xFFF1F6FD);
        canvas.drawPath(path, paint);
    }

    /** {@code u} is one dp at the snowman's own size. */
    private void snowman(Canvas canvas, float cx, float feet, float u, int scarf, int hat) {
        // The arms go behind the middle ball.
        paint.setShader(null);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setColor(0xFF8A6242);
        paint.setStrokeWidth(2.4f * u);
        canvas.drawLine(cx - 15 * u, feet - 58 * u, cx - 36 * u, feet - 72 * u, paint);
        canvas.drawLine(cx + 15 * u, feet - 58 * u, cx + 35 * u, feet - 66 * u, paint);
        paint.setStrokeWidth(1.7f * u);
        canvas.drawLine(cx - 30 * u, feet - 68 * u, cx - 33 * u, feet - 78 * u, paint);
        canvas.drawLine(cx + 29 * u, feet - 64 * u, cx + 36 * u, feet - 74 * u, paint);
        ball(canvas, cx, feet - 24 * u, 26 * u);
        ball(canvas, cx, feet - 56 * u, 19 * u);
        ball(canvas, cx, feet - 83 * u, 14 * u);
        fill(scarf);
        round(canvas, cx - 14 * u, feet - 75 * u, cx + 14 * u, feet - 68 * u, 3.5f * u);
        round(canvas, cx + 4 * u, feet - 72 * u, cx + 11 * u, feet - 52 * u, 2.5f * u);
        // Eyes, smile and buttons.
        fill(0xFF20242C);
        canvas.drawCircle(cx - 5 * u, feet - 87 * u, 1.8f * u, paint);
        canvas.drawCircle(cx + 5 * u, feet - 87 * u, 1.8f * u, paint);
        for (int i = -2; i <= 2; i++) canvas.drawCircle(cx + i * 2.6f * u, feet - (76.5f + i * i * 0.5f) * u, 0.9f * u, paint);
        canvas.drawCircle(cx, feet - 60 * u, 1.9f * u, paint);
        canvas.drawCircle(cx, feet - 50 * u, 1.9f * u, paint);
        // The carrot.
        fill(0xFFFF8A2A);
        path.rewind();
        path.moveTo(cx, feet - 85 * u);
        path.lineTo(cx + 15 * u, feet - 81.5f * u);
        path.lineTo(cx, feet - 80 * u);
        path.close();
        canvas.drawPath(path, paint);
        fill(hat);
        round(canvas, cx - 15 * u, feet - 96.5f * u, cx + 15 * u, feet - 93 * u, 1.7f * u);
        round(canvas, cx - 9.5f * u, feet - 114 * u, cx + 9.5f * u, feet - 94 * u, 2 * u);
        fill(scarf);
        canvas.drawRect(cx - 9.5f * u, feet - 100.5f * u, cx + 9.5f * u, feet - 96.5f * u, paint);
    }

    private void ball(Canvas canvas, float cx, float cy, float r) {
        fill(0xFFFFFFFF);
        paint.setShader(new RadialGradient(cx - r * 0.35f, cy - r * 0.45f, r * 1.7f,
                new int[]{0xFFFFFFFF, 0xFFEDF3FB, 0xFFB9C9DE}, new float[]{0f, 0.45f, 1f}, Shader.TileMode.CLAMP));
        canvas.drawCircle(cx, cy, r, paint);
    }

    private void pumpkin(Canvas canvas, Bitmap lit, float cx, float feet, float dp) {
        if (lit == null) return;
        float half = dp * density / 2;
        box.set(cx - half, feet - half * 2 + 3 * density, cx + half, feet + 3 * density);
        fill(0xFFFFFFFF);
        canvas.drawBitmap(lit, null, box, paint);
    }

    private void lantern(Canvas canvas, float cx, float cy, float dp) {
        float r = dp * density;
        paint.setShader(null);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(1.2f * density);
        paint.setColor(0xFFE7B24A);
        canvas.drawLine(cx, cy - r * 1.3f, cx, cy - r * 0.8f, paint);
        canvas.drawLine(cx, cy + r * 0.8f, cx, cy + r * 1.7f, paint);
        fill(0xFFFFFFFF);
        paint.setShader(new RadialGradient(cx, cy, r * 1.15f, new int[]{0xFFFF8A5C, 0xFFE03131, 0xFFA61E1E},
                new float[]{0f, 0.55f, 1f}, Shader.TileMode.CLAMP));
        box.set(cx - r, cy - r * 0.78f, cx + r, cy + r * 0.78f);
        canvas.drawOval(box, paint);
        fill(0xFFE7B24A);
        canvas.drawRect(cx - r * 0.42f, cy - r * 0.9f, cx + r * 0.42f, cy - r * 0.7f, paint);
        canvas.drawRect(cx - r * 0.42f, cy + r * 0.7f, cx + r * 0.42f, cy + r * 0.9f, paint);
    }

    private void round(Canvas canvas, float l, float t, float r, float b, float radius) {
        box.set(l, t, r, b);
        canvas.drawRoundRect(box, radius, radius, paint);
    }

    private void fill(int color) {
        paint.setShader(null);
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(color);
    }
}
