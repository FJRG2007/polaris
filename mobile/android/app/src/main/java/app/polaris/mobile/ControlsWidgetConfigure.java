package app.polaris.mobile;

import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.os.Bundle;
import android.widget.Button;
import android.widget.CheckBox;
import java.util.ArrayList;
import java.util.List;

/** Which controls a new widget shows. Nothing ticked: the ones starred in Places. */
public final class ControlsWidgetConfigure extends ControlPickerActivity {
    private int widgetId = AppWidgetManager.INVALID_APPWIDGET_ID;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        // Backing out adds nothing to the home screen.
        setResult(RESULT_CANCELED);
        widgetId = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish();
            return;
        }
        open(R.string.controls_pick_title);
    }

    @Override
    void show(List<Controls.Control> controls) {
        say(getString(R.string.controls_pick_hint));
        List<CheckBox> boxes = new ArrayList<>();
        for (Controls.Control control : controls) {
            if (control.primary() == null) continue;
            CheckBox box = new CheckBox(this);
            box.setText(control.name);
            box.setTextColor(getColor(R.color.foreground));
            box.setTag(control.id);
            box.setOnCheckedChangeListener((view, checked) -> {
                int ticked = 0;
                for (CheckBox other : boxes) ticked += other.isChecked() ? 1 : 0;
                if (ticked > ControlsWidget.ROWS) view.setChecked(false);
            });
            boxes.add(box);
            list.addView(box);
        }
        Button done = new Button(this);
        done.setText(R.string.controls_add);
        done.setOnClickListener(view -> {
            List<String> ids = new ArrayList<>();
            for (CheckBox box : boxes) {
                if (box.isChecked()) ids.add((String) box.getTag());
            }
            ControlsWidget.choose(this, widgetId, ids);
            setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId));
            finish();
        });
        list.addView(done);
    }
}
