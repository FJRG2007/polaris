package app.polaris.tv;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONException;
import org.json.JSONObject;

import java.time.LocalDate;

/**
 * The times of year Home dresses up for by itself, on the dates Polaris uses everywhere else
 * (dashboard/packages/core/src/seasons.ts): Halloween from 7 October to 2 November, winter from 15 November to 9
 * January with New Year's Eve and Day carved out of it, and the first fifteen days of the lunar year. A linked TV
 * keeps to its Polaris's own calendar, which an admin can move or turn off. Read on this TV's date.
 */
final class Season {

    /** On this TV: whether Home dresses up for the time of year. On unless somebody turned it off. */
    static final String KEY = "seasonal_look";
    /** The linked Polaris's calendar as it last sent it, {@link #OFF} when it has seasons turned off, or unset. */
    static final String CALENDAR_KEY = "seasonal_calendar";
    static final String OFF = "off";

    private Season() {
    }

    /** {@link #on} for this TV: "" when somebody turned the seasonal look off here. */
    static String now(Context context, LocalDate day) {
        SharedPreferences choices = context.getSharedPreferences(Config.SETTINGS_NAME, Context.MODE_PRIVATE);
        return choices.getBoolean(KEY, true) ? on(day, choices.getString(CALENDAR_KEY, "")) : "";
    }

    /** The festival whose look Home wears on {@code day}, or "" for none. */
    static String on(LocalDate day, String calendar) {
        if (OFF.equals(calendar)) return "";
        JSONObject own = read(calendar);
        int month = day.getMonthValue(), date = day.getDayOfMonth();
        if (in(own, "newYear", month, date, 1231, 101)) return Festival.NEW_YEAR;
        if (in(own, "winter", month, date, 1115, 109)) return Festival.CHRISTMAS;
        if (in(own, "halloween", month, date, 1007, 1102)) return Festival.HALLOWEEN;
        int[] lunar = Lunar.fromSolar(date, month, day.getYear(), 8);
        // A leap year repeats a month; the repeat is not the new year again.
        if (lunar[3] == 0 && in(own, "lunarNewYear", lunar[1], lunar[0], 101, 115)) return Festival.LUNAR_NEW_YEAR;
        return "";
    }

    /** Whether Home greets by the holiday too: winter's look is up for weeks, "Merry Christmas" only around it. */
    static boolean greets(String festival, LocalDate day) {
        if (!Festival.CHRISTMAS.equals(festival)) return true;
        int at = day.getMonthValue() * 100 + day.getDayOfMonth();
        return at >= 1220 || at <= 107;
    }

    private static JSONObject read(String calendar) {
        if (calendar == null || calendar.isEmpty()) return null;
        try {
            return new JSONObject(calendar);
        } catch (JSONException notJson) {
            return null;
        }
    }

    /**
     * Whether a day is in a season's window, both ends included, across the year end when it crosses it. Days are
     * month * 100 + day. The window is the Polaris's own when it sent a whole one.
     */
    private static boolean in(JSONObject own, String season, int month, int date, int from, int to) {
        JSONObject rule = own == null ? null : own.optJSONObject(season);
        if (rule != null) {
            if (!rule.optBoolean("enabled", true)) return false;
            JSONObject window = rule.optJSONObject("window");
            int first = day(window, "from"), last = day(window, "to");
            if (first > 0 && last > 0) {
                from = first;
                to = last;
            }
        }
        int at = month * 100 + date;
        return from <= to ? at >= from && at <= to : at >= from || at <= to;
    }

    private static int day(JSONObject window, String end) {
        JSONObject day = window == null ? null : window.optJSONObject(end);
        if (day == null) return 0;
        int month = day.optInt("month"), date = day.optInt("day");
        return month >= 1 && month <= 12 && date >= 1 && date <= 31 ? month * 100 + date : 0;
    }
}
