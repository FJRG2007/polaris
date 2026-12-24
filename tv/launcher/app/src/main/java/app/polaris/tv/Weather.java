package app.polaris.tv;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.drawable.Drawable;
import android.view.View;
import android.widget.TextView;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Locale;

/**
 * The weather outside, as the linked Polaris last told this TV with its state: one line with the sky's drawing, the
 * temperature and today's range, under the date on Home and on the screensaver. The TV asks nobody for it and never
 * learns where the home is. A reading older than two hours is not shown.
 */
final class Weather {

    /** On this TV: whether the line shows. On unless somebody turned it off. */
    static final String KEY = "weather_line";
    private static final String READING_KEY = "weather_reading", READ_AT_KEY = "weather_read_at";
    static final long FRESH_MS = 2 * 60 * 60_000L;

    /** The sky, by the name Polaris gives it: its drawing and its word. */
    private static final Object[][] SKIES = {
            {"clear", R.drawable.ic_sky_clear, R.string.sky_clear},
            {"partly", R.drawable.ic_sky_partly, R.string.sky_partly},
            {"cloudy", R.drawable.ic_sky_cloudy, R.string.sky_cloudy},
            {"fog", R.drawable.ic_sky_fog, R.string.sky_fog},
            {"drizzle", R.drawable.ic_sky_rain, R.string.sky_drizzle},
            {"rain", R.drawable.ic_sky_rain, R.string.sky_rain},
            {"snow", R.drawable.ic_sky_snow, R.string.sky_snow},
            {"storm", R.drawable.ic_sky_storm, R.string.sky_storm}};

    final String sky;
    final double temperature;
    /** Today's range, NaN when Polaris had none. */
    final double high, low;

    private Weather(String sky, double temperature, double high, double low) {
        this.sky = sky;
        this.temperature = temperature;
        this.high = high;
        this.low = low;
    }

    /** A reading as Polaris writes it, or null when it is not one. */
    static Weather parse(JSONObject reading) {
        if (reading == null) return null;
        double now = reading.optDouble("temperature", Double.NaN);
        String sky = reading.optString("group", "");
        if (Double.isNaN(now) || at(sky) < 0) return null;
        return new Weather(sky, now, reading.optDouble("high", Double.NaN), reading.optDouble("low", Double.NaN));
    }

    private static int at(String sky) {
        for (int i = 0; i < SKIES.length; i++) if (SKIES[i][0].equals(sky)) return i;
        return -1;
    }

    /** Keeps what the instance said; a null reading leaves the last one to grow old. */
    static void remember(SharedPreferences.Editor edit, JSONObject reading, long now) {
        if (parse(reading) != null) edit.putString(READING_KEY, reading.toString()).putLong(READ_AT_KEY, now);
    }

    static void forget(SharedPreferences.Editor edit) {
        edit.remove(READING_KEY).remove(READ_AT_KEY);
    }

    /** The reading to show, or null: turned off, none yet, or too old to be the weather now. */
    static Weather now(Context context) {
        SharedPreferences kept = context.getSharedPreferences(Config.SETTINGS_NAME, Context.MODE_PRIVATE);
        if (!kept.getBoolean(KEY, true)) return null;
        long age = System.currentTimeMillis() - kept.getLong(READ_AT_KEY, 0);
        if (age < 0 || age > FRESH_MS) return null;
        try {
            return parse(new JSONObject(kept.getString(READING_KEY, "")));
        } catch (JSONException none) {
            return null;
        }
    }

    /** Fahrenheit where people read it, Celsius everywhere else. */
    static String degrees(double celsius, Locale tv) {
        boolean fahrenheit = "US".equals(tv.getCountry()) || "LR".equals(tv.getCountry()) || "MM".equals(tv.getCountry());
        return Math.round(fahrenheit ? celsius * 9 / 5 + 32 : celsius) + "\u00B0";
    }

    /** Fills {@code line} with the weather now, or hides it. */
    static void show(TextView line) {
        if (line == null) return;
        Context context = line.getContext();
        Weather now = now(context);
        if (now == null) {
            line.setVisibility(View.GONE);
            return;
        }
        // The TV's own region decides the unit, whatever language the launcher speaks.
        Locale tv = android.content.res.Resources.getSystem().getConfiguration().getLocales().get(0);
        Object[] sky = SKIES[at(now.sky)];
        String text = degrees(now.temperature, tv) + "  " + context.getString((Integer) sky[2]);
        if (!Double.isNaN(now.high) && !Double.isNaN(now.low)) {
            text += "  \u00B7  " + degrees(now.low, tv) + " / " + degrees(now.high, tv);
        }
        line.setText(text);
        Drawable icon = context.getDrawable((Integer) sky[1]);
        int size = Math.round(line.getTextSize() * 1.35f);
        icon.setBounds(0, 0, size, size);
        icon.setTint(line.getCurrentTextColor());
        line.setCompoundDrawables(icon, null, null, null);
        line.setCompoundDrawablePadding(size / 3);
        line.setVisibility(View.VISIBLE);
    }
}
