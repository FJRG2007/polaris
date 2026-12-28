package app.polaris.tv;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.UserManager;
import android.service.notification.NotificationListenerService;

/**
 * Starts this launcher's process after the firmware has killed it.
 *
 * A notification listener keeps its approval across a force stop, and the system binds it again
 * once the process is gone. That rebind is what brings Home back on TCL and Xiaomi. No notification
 * is read. The same approval is what lets this app read what is playing ({@link NowPlayingRun}).
 * Enable with {@code cmd notification allow_listener app.polaris.tv/.GuardRevival}.
 */
public class GuardRevival extends NotificationListenerService {
    private BroadcastReceiver unlocked;

    @Override
    public void onListenerConnected() {
        UserManager users = getSystemService(UserManager.class);
        if (users != null && !users.isUserUnlocked()) {
            if (unlocked != null) return;
            unlocked = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    stopWaiting();
                    ready();
                }
            };
            registerReceiver(unlocked, new IntentFilter(Intent.ACTION_USER_UNLOCKED));
            if (users.isUserUnlocked()) {
                stopWaiting();
                ready();
            }
            return;
        }
        ready();
    }

    /** Once the user's storage, and so the link to a Polaris, can be read. */
    private void ready() {
        GuardKeep.ensureHomeKey(this);
        NowPlayingRun.start(this);
        ShowInbox.ensure(this);
    }

    @Override
    public void onListenerDisconnected() {
        NowPlayingRun.stop();
    }

    private void stopWaiting() {
        if (unlocked == null) return;
        try {
            unregisterReceiver(unlocked);
        } catch (RuntimeException ignored) {
        }
        unlocked = null;
    }

    @Override
    public void onDestroy() {
        stopWaiting();
        NowPlayingRun.stop();
        super.onDestroy();
    }
}
