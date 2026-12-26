package app.polaris.tv;

import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.widget.Toast;

/**
 * The installer's word on a self-update: the system confirm when Android asks for one, and the result. Reported
 * to Polaris when the update came from there; said on the TV either way.
 */
public final class UpdateStatusReceiver extends BroadcastReceiver {

    @Override
    @SuppressWarnings("deprecation")
    public void onReceive(Context context, Intent intent) {
        if (!SelfUpdateRun.ACTION_STATUS.equals(intent.getAction())) return;
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, SelfUpdate.STATUS_FAILURE);
        String requestId = intent.getStringExtra(SelfUpdateRun.EXTRA_REQUEST);
        Context app = context.getApplicationContext();
        String addon = intent.getStringExtra(CatalogInstall.EXTRA_ADDON);
        if (addon != null) {
            CatalogInstall.onStatus(app, addon, status, intent);
            return;
        }
        if (intent.getBooleanExtra(SelfUpdateRun.EXTRA_AUTOMATIC, false) && status != SelfUpdate.STATUS_SUCCESS) {
            // Nobody asked for this one, so no dialog and no message over whatever they are doing: the session is
            // dropped and Home offers the install.
            if (status == SelfUpdate.STATUS_PENDING_USER_ACTION) abandon(app, intent);
            SelfUpdateRun.hold(app);
            AutoUpdate.changed();
            return;
        }
        if (status == SelfUpdate.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                try {
                    // Polaris TV is the Home app, which Android lets start an activity from the background.
                    app.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (ActivityNotFoundException | SecurityException blocked) {
                    status = SelfUpdate.STATUS_FAILURE_BLOCKED;
                }
            }
            if (status == SelfUpdate.STATUS_PENDING_USER_ACTION) {
                Toast.makeText(app, R.string.update_confirm_on_tv, Toast.LENGTH_LONG).show();
            }
        } else if (status != SelfUpdate.STATUS_SUCCESS) {
            String why = SelfUpdateRun.why(app, SelfUpdate.failureFor(status));
            Toast.makeText(app, app.getString(R.string.update_failed, why), Toast.LENGTH_LONG).show();
        }
        boolean installed = status == SelfUpdate.STATUS_SUCCESS;
        AutoUpdate.changed();
        if (requestId == null && !installed) return;
        int reported = status;
        String slot = intent.getStringExtra(SelfUpdateRun.EXTRA_SLOT);
        PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                if (installed) SelfUpdateRun.discardDownload(app);
                if (requestId != null) {
                    SelfUpdate update = SelfUpdateRun.forRequest(app, slot);
                    if (update != null) update.onStatus(requestId, reported);
                }
                // The state poll carries this build's version, so Account > TV shows it without waiting for Home.
                PolarisLink link = !installed ? null
                        : requestId != null ? PolarisLink.load(app, slot) : PolarisLink.loadDevice(app);
                if (link != null) link.state();
            } catch (java.io.IOException later) {
                // Reported on the next poll instead.
            } finally {
                pending.finish();
            }
        }, "polaris-update-status").start();
    }

    private static void abandon(Context context, Intent intent) {
        int session = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
        try {
            context.getPackageManager().getPackageInstaller().abandonSession(session);
        } catch (RuntimeException gone) {
            // Already closed by the system.
        }
    }
}
