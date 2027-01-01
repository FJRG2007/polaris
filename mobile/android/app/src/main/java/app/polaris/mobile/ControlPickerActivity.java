package app.polaris.mobile;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.List;

/** A screen that lists controls read from the person's Polaris, for picking or writing a tag. */
abstract class ControlPickerActivity extends Activity {
    private final Handler main = new Handler(Looper.getMainLooper());
    LinearLayout list;
    private ProgressBar loading;
    private TextView note;

    /** Call from onCreate: draws the title and reads the controls. */
    final void open(int title) {
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setPadding(pad, pad, pad, pad);
        TextView heading = new TextView(this);
        heading.setText(title);
        heading.setTextColor(getColor(R.color.foreground));
        heading.setTextSize(22);
        list.addView(heading);
        note = new TextView(this);
        note.setTextColor(getColor(R.color.muted));
        note.setTextSize(14);
        note.setPadding(0, pad / 3, 0, pad / 2);
        note.setVisibility(View.GONE);
        list.addView(note);
        loading = new ProgressBar(this);
        list.addView(loading, new LinearLayout.LayoutParams(-2, -2));
        ScrollView scroll = new ScrollView(this);
        SystemInsets.pad(scroll);
        scroll.addView(list);
        setContentView(scroll);

        new Thread(() -> {
            try {
                List<Controls.Control> controls = ControlsClient.refresh(getApplicationContext());
                main.post(() -> {
                    if (isFinishing()) return;
                    loading.setVisibility(View.GONE);
                    show(controls);
                });
            } catch (PolarisHttp.Refused refused) {
                main.post(() -> say(refused.getMessage()));
            } catch (Exception failed) {
                main.post(() -> say(getString(R.string.controls_failed)));
            }
        }, "control-list").start();
    }

    /** The controls have arrived. */
    abstract void show(List<Controls.Control> controls);

    final void say(String text) {
        if (isFinishing()) return;
        loading.setVisibility(View.GONE);
        note.setText(text);
        note.setVisibility(View.VISIBLE);
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
