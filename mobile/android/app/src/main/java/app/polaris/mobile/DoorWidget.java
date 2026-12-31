package app.polaris.mobile;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;

/**
 * A door on the home screen: one press, the phone's lock or a fingerprint, and it opens (`ControlActionActivity`).
 * The widget draws only what it was told: the door's name.
 */
public final class DoorWidget extends AppWidgetProvider {
    private static final String PREFS = "door-widgets";

    /** Remember which door this widget opens. */
    static void choose(Context context, int widgetId, String deviceId, String name) {
        prefs(context).edit().putString(widgetId + ":id", deviceId).putString(widgetId + ":name", name).apply();
        draw(context, widgetId);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        for (int widgetId : widgetIds) draw(context, widgetId);
    }

    @Override
    public void onDeleted(Context context, int[] widgetIds) {
        SharedPreferences.Editor editor = prefs(context).edit();
        for (int widgetId : widgetIds) editor.remove(widgetId + ":id").remove(widgetId + ":name");
        editor.apply();
    }

    /** Draw one widget: its door and the offer to open it. */
    static void draw(Context context, int widgetId) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_door);
        String name = prefs(context).getString(widgetId + ":name", null);
        views.setTextViewText(R.id.door_name, name != null ? name : context.getString(R.string.door_widget_label));
        views.setTextViewText(R.id.door_status, context.getString(R.string.door_tap));
        String deviceId = prefs(context).getString(widgetId + ":id", null);
        if (Controls.isId(deviceId)) {
            views.setOnClickPendingIntent(R.id.door_widget, PendingIntent.getActivity(context, widgetId,
                    ControlActionActivity.intent(context, deviceId, "open", false),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        }
        AppWidgetManager.getInstance(context).updateAppWidget(widgetId, views);
    }

    /** Every door widget, redrawn: after signing in, say, so none keeps saying it is signed out. */
    static void redrawAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        for (int widgetId : manager.getAppWidgetIds(new ComponentName(context, DoorWidget.class))) {
            draw(context, widgetId);
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
