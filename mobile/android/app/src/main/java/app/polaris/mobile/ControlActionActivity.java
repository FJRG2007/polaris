package app.polaris.mobile;

import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.widget.Toast;

/**
 * One press from a widget, a tile, a link or a tag, over whatever is on screen. Opening and unlocking ask for the
 * phone's lock or a fingerprint first, every time. Not exported: only this app's own intents reach it, and a link
 * (`LinkActivity`) arrives asking to be confirmed by name.
 */
public final class ControlActionActivity extends VaultAuthActivity {
    private static final String EXTRA_ID = "control";
    private static final String EXTRA_ACTION = "action";
    private static final String EXTRA_CONFIRM = "confirm";
    private String name = "";

    /** `action` null means whatever one press does to it now. `confirm` asks by name first. */
    static Intent intent(Context context, String id, String action, boolean confirm) {
        return new Intent(context, ControlActionActivity.class)
                .setAction("app.polaris.mobile.CONTROL." + id + "." + action)
                .putExtra(EXTRA_ID, id)
                .putExtra(EXTRA_ACTION, action)
                .putExtra(EXTRA_CONFIRM, confirm)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        String id = getIntent().getStringExtra(EXTRA_ID);
        // Recreated after the system dropped it: the press is over, never repeated.
        if (saved != null || !Controls.isId(id)) {
            finish();
            return;
        }
        new Thread(() -> look(id), "control-press").start();
    }

    /** What a press does depends on the state now, not on what a widget drew. */
    private void look(String id) {
        Controls.Control control;
        try {
            control = ControlsClient.find(ControlsClient.refresh(getApplicationContext()), id);
        } catch (PolarisHttp.Refused refused) {
            end(refused.getMessage());
            return;
        } catch (Exception failed) {
            end(getString(R.string.controls_failed));
            return;
        }
        String asked = getIntent().getStringExtra(EXTRA_ACTION);
        String action = control == null ? null : asked == null ? control.primary() : asked;
        if (action == null || !control.actions.contains(action)) {
            end(getString(R.string.controls_gone));
            return;
        }
        runOnUiThread(() -> proceed(control, action));
    }

    private void proceed(Controls.Control control, String action) {
        if (isFinishing()) return;
        name = control.name;
        Runnable go = () -> {
            if (!Controls.isProtected(action)) {
                send(control, action);
                return;
            }
            authenticate(() -> send(control, action), () -> end(getString(R.string.controls_not_recognized)));
        };
        if (!getIntent().getBooleanExtra(EXTRA_CONFIRM, false)) {
            go.run();
            return;
        }
        new AlertDialog.Builder(this, R.style.Theme_Polaris_Dialog)
                .setTitle(getString(R.string.controls_confirm, control.name))
                .setPositiveButton(R.string.controls_open, (dialog, which) -> go.run())
                .setNegativeButton(android.R.string.cancel, (dialog, which) -> finish())
                .setOnCancelListener(dialog -> finish())
                .show();
    }

    private void send(Controls.Control control, String action) {
        Context app = getApplicationContext();
        new Thread(() -> {
            String said;
            try {
                said = control.name + ": " + ControlsClient.run(app, control.id, control.kind, action);
                ControlsClient.refresh(app);
            } catch (PolarisHttp.Refused refused) {
                said = refused.getMessage();
            } catch (Exception failed) {
                said = app.getString(R.string.controls_failed);
            }
            ControlsWidget.redrawAll(app);
            end(said);
        }, "control-run").start();
    }

    private void end(String said) {
        runOnUiThread(() -> {
            Toast.makeText(getApplicationContext(), said, Toast.LENGTH_LONG).show();
            finish();
        });
    }

    @Override
    String promptTitle() {
        return getString(R.string.controls_confirm, name);
    }

    @Override
    String promptSubtitle() {
        return getString(R.string.controls_prove);
    }
}
