package app.polaris.mobile;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;
import android.view.View;
import android.widget.RemoteViews;
import java.util.ArrayList;
import java.util.List;

/**
 * The person's controls on the home screen, one press each. Which ones is picked when it is placed; none picked means
 * the ones starred in Places. Drawn from the last list at once, and again when the instance answers.
 */
public final class ControlsWidget extends AppWidgetProvider {
    private static final String PREFS = "control-widgets";
    static final int ROWS = 6;
    private static final int[] ROW_IDS = {
        R.id.control_1, R.id.control_2, R.id.control_3, R.id.control_4, R.id.control_5, R.id.control_6
    };

    static void choose(Context context, int widgetId, List<String> ids) {
        prefs(context).edit().putString(String.valueOf(widgetId), String.join(",", ids)).apply();
        draw(context, widgetId);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        redrawAll(context);
        refresh(context, goAsync());
    }

    @Override
    public void onDeleted(Context context, int[] widgetIds) {
        SharedPreferences.Editor editor = prefs(context).edit();
        for (int widgetId : widgetIds) editor.remove(String.valueOf(widgetId));
        editor.apply();
    }

    private static void refresh(Context context, BroadcastReceiver.PendingResult pending) {
        Context app = context.getApplicationContext();
        new Thread(() -> {
            try {
                ControlsClient.refresh(app);
            } catch (Exception unreachable) {
                // The last list stands; a signed-out phone had it cleared and says so.
            }
            redrawAll(app);
            if (pending != null) pending.finish();
        }, "controls-widget").start();
    }

    /** Read the list again and redraw: after the app was open, say, where a person may have signed in or starred. */
    static void refreshAll(Context context) {
        refresh(context, null);
    }

    static void redrawAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        for (int widgetId : manager.getAppWidgetIds(new ComponentName(context, ControlsWidget.class))) {
            draw(context, widgetId);
        }
    }

    private static void draw(Context context, int widgetId) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_controls);
        List<Controls.Control> shown = shown(context, widgetId);
        views.setViewVisibility(R.id.controls_empty, shown.isEmpty() ? View.VISIBLE : View.GONE);
        for (int row = 0; row < ROWS; row++) {
            if (row >= shown.size()) {
                views.setViewVisibility(ROW_IDS[row], View.GONE);
                continue;
            }
            Controls.Control control = shown.get(row);
            views.setViewVisibility(ROW_IDS[row], View.VISIBLE);
            boolean on = "on".equals(control.state);
            boolean locked = "locked".equals(control.state);
            String mark = locked ? "\uD83D\uDD12 " : "unlocked".equals(control.state) ? "\uD83D\uDD13 " : on ? "\u25CF " : "";
            views.setTextViewText(ROW_IDS[row], mark + control.name);
            views.setOnClickPendingIntent(ROW_IDS[row], PendingIntent.getActivity(context, widgetId * ROWS + row,
                    ControlActionActivity.intent(context, control.id, null, false),
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        }
        AppWidgetManager.getInstance(context).updateAppWidget(widgetId, views);
    }

    private static List<Controls.Control> shown(Context context, int widgetId) {
        List<Controls.Control> all = ControlsClient.cached(context);
        String picked = prefs(context).getString(String.valueOf(widgetId), "");
        List<Controls.Control> shown = new ArrayList<>();
        if (!picked.isEmpty()) {
            for (String id : picked.split(",")) {
                Controls.Control control = ControlsClient.find(all, id);
                if (control != null) shown.add(control);
            }
        } else {
            for (Controls.Control control : all) {
                if (control.favorite) shown.add(control);
            }
            if (shown.isEmpty()) shown.addAll(all);
        }
        shown.removeIf(control -> control.primary() == null);
        return shown.size() > ROWS ? shown.subList(0, ROWS) : shown;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
