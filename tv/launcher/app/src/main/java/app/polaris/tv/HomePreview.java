package app.polaris.tv;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.Shader;
import android.util.AttributeSet;
import android.view.View;

/**
 * Home in small, at the top of its settings: the apps per row, the rows under the dock, how much of the wallpaper
 * the dock lets through and the clock change in it as they are picked, so nobody has to leave to see what a number
 * does.
 */
public final class HomePreview extends View {

    /** The tiles' colors, dim enough to read as stand-ins for apps rather than as buttons. */
    private static final int[] TILES = {0xFF7C4DFF, 0xFF2F9BFF, 0xFFE5484D, 0xFF2FB380, 0xFFF2A33A, 0xFFB45CFF, 0xFF3FB8C9};

    private final float density;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final RectF box = new RectF();
    private int columns = 5, rows = 1, opacity = 100;
    private String clock = "";
    private Bitmap wallpaper;

    public HomePreview(Context context, AttributeSet attrs) {
        super(context, attrs);
        density = getResources().getDisplayMetrics().density;
        paint.setTypeface(UiFont.get(context, R.string.font_light));
    }

    void show(int columns, int rows, int opacity, String clock) {
        this.columns = columns;
        this.rows = rows;
        this.opacity = opacity;
        this.clock = clock;
        invalidate();
    }

    void wallpaper(Bitmap picture) {
        wallpaper = picture;
        invalidate();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        float h = getHeight(), w = Math.min(getWidth(), h * 16 / 9);
        float left = (getWidth() - w) / 2;
        box.set(left, 0, left + w, h);
        paint.setStyle(Paint.Style.FILL);
        paint.setColor(0xFFFFFFFF);
        if (wallpaper != null) {
            BitmapShader shader = new BitmapShader(wallpaper, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP);
            float scale = Math.max(w / wallpaper.getWidth(), h / wallpaper.getHeight());
            Matrix place = new Matrix();
            place.setScale(scale, scale);
            place.postTranslate(left + (w - wallpaper.getWidth() * scale) / 2, (h - wallpaper.getHeight() * scale) / 2);
            shader.setLocalMatrix(place);
            paint.setShader(shader);
        } else {
            paint.setShader(new LinearGradient(left, 0, left + w, h,
                    new int[]{0xFF2A2350, 0xFF16233F, 0xFF0C1018}, null, Shader.TileMode.CLAMP));
        }
        float corner = 12 * density;
        canvas.drawRoundRect(box, corner, corner, paint);
        paint.setShader(null);
        canvas.save();
        canvas.clipRect(box);

        paint.setColor(0xE6FFFFFF);
        paint.setTextSize(h * 0.13f);
        canvas.drawText(clock, left + w * 0.06f, h * 0.2f, paint);

        // The same proportions as Home: tiles 16:9, the dock on its band, the rows after it below.
        float side = w * 0.07f, gap = w * 0.018f;
        float tile = (w - 2 * side - gap * (columns - 1)) / columns, tileH = tile * 9 / 16;
        float pad = gap * 0.9f;
        float room = h * 0.95f - (rows + 1) * tileH - rows * (gap + pad) - pad;
        float top = Math.max(h * 0.27f, room);
        float r = tile * 0.12f;
        box.set(left + side - pad, top - pad, left + w - side + pad, top + tileH + pad);
        paint.setColor((Math.round(opacity * 2.55f) << 24) | 0x1E2027);
        canvas.drawRoundRect(box, r + pad, r + pad, paint);
        for (int row = 0; row <= rows; row++) {
            for (int i = 0; i < columns; i++) {
                float x = left + side + i * (tile + gap);
                box.set(x, top, x + tile, top + tileH);
                paint.setColor(TILES[(i + row * 3) % TILES.length]);
                paint.setAlpha(row == 0 ? 235 : 150);
                canvas.drawRoundRect(box, r, r, paint);
            }
            top += tileH + gap + (row == 0 ? pad : 0);
        }
        canvas.restore();
    }
}
