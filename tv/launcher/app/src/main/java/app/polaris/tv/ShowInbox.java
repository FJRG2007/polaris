package app.polaris.tv;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.os.UserManager;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/**
 * Listens for what the TV's owner sends it to show (a file, their screen): one request held open against
 * /api/tv/inbox, so it opens within a moment of being sent without polling.
 *
 * One listener per process, whatever is in front and with the screen off. It is not a service of its own: it runs as
 * long as something already keeps this process up - this launcher being Home, {@link GuardRevival},
 * {@link HomeKeyService} or {@link InputKeyService} - and each of them calls {@link #ensure} when it starts.
 * A TV that suspends its processor in standby receives nothing until it wakes.
 */
final class ShowInbox {

    /** How long the Polaris holds the request, and how long this waits for its answer. */
    static final int WAIT_S = 25;
    static final int READ_TIMEOUT_MS = (WAIT_S + 10) * 1000;
    private static final long RETRY_MS = 15_000;
    /** The most a run of failures waits; also what an instance that cannot answer this is left for. */
    private static final long MAX_RETRY_MS = 5 * 60_000;
    /** The least between two asks, whatever the instance answers. */
    private static final long GAP_MS = 2_000;
    /** The same show answered again within this long is not opened again. */
    static final long REPEAT_MS = 60_000;
    /** Long enough for the activity to take over keeping the screen on. */
    private static final long WAKE_MS = 10_000;
    private static final String CHANNEL = "show";
    private static final int NOTIFICATION = 7301;

    private static final Pattern PATH = Pattern.compile("/tv-show\\?lang=[A-Za-z-]{2,12}#[A-Za-z0-9._-]{10,600}");
    private static final Pattern UUID = Pattern.compile(
            "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");

    /** One thing to show: its id, and the page of this Polaris that draws it. */
    static final class Show {
        final String id;
        final String path;

        Show(String id, String path) {
            this.id = id;
            this.path = path;
        }
    }

    /**
     * The show in an answer, or null when there is none or it is not one this TV may open: only the show page, on
     * the instance's own origin, is ever loaded.
     */
    static Show parse(String body) {
        try {
            JSONObject show = new JSONObject(body).optJSONObject("show");
            if (show == null) return null;
            String id = show.optString("id", "");
            String path = show.optString("path", "");
            return UUID.matcher(id).matches() && PATH.matcher(path).matches() ? new Show(id, path) : null;
        } catch (JSONException notPolaris) {
            return null;
        }
    }

    /** The pause after an answer: {@code status} 0 is no answer at all, {@code failures} counts them in a row. */
    static long pause(int status, int failures) {
        if (status >= 200 && status < 300) return GAP_MS;
        // No such route (an older Polaris), or a key that may be switched on again: asked seldom.
        if (status == 404 || status == 401) return MAX_RETRY_MS;
        return Math.min(MAX_RETRY_MS, RETRY_MS << Math.min(Math.max(failures - 1, 0), 5));
    }

    static boolean repeated(String id, long now, String lastId, long lastAt) {
        return Objects.equals(id, lastId) && now - lastAt < REPEAT_MS;
    }

    /**
     * Whether Android lets this app open a screen right now. Before Android 10 anyone may; since then this launcher
     * may while one of its screens is in front, while it is Home, or while one of its accessibility helpers is bound
     * (the system binds those with BIND_ALLOW_BACKGROUND_ACTIVITY_STARTS). A notification listener alone may not.
     */
    static boolean mayStart(int sdk, boolean inFront, boolean home, boolean accessibility) {
        return sdk < Build.VERSION_CODES.Q || inFront || home || accessibility;
    }

    /** The running listener's cancel flag, null while none runs. */
    private static AtomicBoolean running;
    /** Waited on between asks, so the screen coming on can cut a long pause short. */
    private static final Object pauses = new Object();
    private static boolean woken;
    private static boolean watchingScreen;
    private static String lastId;
    private static long lastAt;

    /** Starts listening; does nothing on a TV with no Polaris, while locked after boot, or when already listening. */
    static synchronized void ensure(Context context) {
        if (running != null) return;
        Context app = context.getApplicationContext();
        UserManager users = app.getSystemService(UserManager.class);
        if (users != null && !users.isUserUnlocked()) return;
        if (!PolarisLink.connected(app, TvAccounts.activeSlot(app))) return;
        watchScreen(app);
        AtomicBoolean cancelled = new AtomicBoolean();
        running = cancelled;
        new Thread(() -> listen(app, cancelled), "polaris-show").start();
    }

    /** The link in use changed (another profile, account or none): an answer to the old one is ignored. */
    static synchronized void restart(Context context) {
        if (running != null) running.set(true);
        running = null;
        wake();
        ensure(context);
    }

    private static void wake() {
        synchronized (pauses) {
            woken = true;
            pauses.notifyAll();
        }
    }

    private static void watchScreen(Context app) {
        if (watchingScreen) return;
        watchingScreen = true;
        app.registerReceiver(new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                // The network is back after standby: do not sit out the rest of a backoff.
                wake();
            }
        }, new IntentFilter(Intent.ACTION_SCREEN_ON));
    }

    private static void listen(Context app, AtomicBoolean cancelled) {
        Handler main = new Handler(Looper.getMainLooper());
        PolarisLink link = null;
        int failures = 0;
        while (!cancelled.get()) {
            String slot = TvAccounts.activeSlot(app);
            if (link == null || !link.slot.equals(slot)) link = PolarisLink.load(app, slot);
            if (link == null) break;
            int status = 0;
            try {
                PolarisFailover.Reply reply = link.inbox();
                if (cancelled.get()) return;
                status = reply.status;
                Show show = reply.ok() ? parse(reply.body) : null;
                if (show != null) {
                    String url = link.showOrigin() + show.path;
                    String from = link.slot;
                    main.post(() -> {
                        if (!cancelled.get() && from.equals(TvAccounts.activeSlot(app))) open(app, show.id, url, from);
                    });
                }
            } catch (IOException unreachable) {
                // status stays 0
            }
            failures = status >= 200 && status < 300 ? 0 : failures + 1;
            long until = SystemClock.elapsedRealtime() + pause(status, failures);
            synchronized (pauses) {
                woken = false;
                try {
                    for (long left = until - SystemClock.elapsedRealtime(); !woken && left > 0;
                            left = until - SystemClock.elapsedRealtime()) {
                        pauses.wait(left);
                    }
                } catch (InterruptedException stopped) {
                    break;
                }
                if (woken) failures = 0;
            }
        }
        synchronized (ShowInbox.class) {
            if (running == cancelled) running = null;
        }
    }

    /** Puts a show on the screen, waking it first; on the main thread. */
    private static void open(Context app, String id, String url, String slot) {
        long now = SystemClock.elapsedRealtime();
        if (repeated(id, now, lastId, lastAt)) return;
        lastId = id;
        lastAt = now;
        Intent show = new Intent(app, ShowActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(ShowActivity.EXTRA_ID, id)
                .putExtra(ShowActivity.EXTRA_URL, url)
                .putExtra(ShowActivity.EXTRA_SLOT, slot);
        wakeScreen(app);
        boolean accessibility = HomeKeyService.running != null || InputKeyService.running != null;
        if (mayStart(Build.VERSION.SDK_INT, MainActivity.inFront || ShowActivity.showing(), isHome(app), accessibility)) {
            app.startActivity(show);
        } else {
            announce(app, show);
        }
    }

    private static boolean isHome(Context app) {
        ResolveInfo home = app.getPackageManager().resolveActivity(
                new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), PackageManager.MATCH_DEFAULT_ONLY);
        return home != null && app.getPackageName().equals(home.activityInfo.packageName);
    }

    /** Turns the screen on and ends a screensaver: a short wake lock does both. */
    @SuppressWarnings("deprecation")
    private static void wakeScreen(Context app) {
        PowerManager power = app.getSystemService(PowerManager.class);
        if (power == null) return;
        power.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP, "polaris:show")
                .acquire(WAKE_MS);
    }

    /**
     * Where Android will not let this app open the show: a notification that asks for the full screen. Many TVs
     * draw no notifications, and Android 13+ drops it unless notifications were allowed.
     */
    private static void announce(Context app, Intent show) {
        NotificationManager notifications = app.getSystemService(NotificationManager.class);
        if (notifications == null) return;
        notifications.createNotificationChannel(new NotificationChannel(
                CHANNEL, app.getString(R.string.polaris_title), NotificationManager.IMPORTANCE_HIGH));
        PendingIntent open = PendingIntent.getActivity(app, 0, show,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        notifications.notify(NOTIFICATION, new Notification.Builder(app, CHANNEL)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(app.getString(R.string.polaris_title))
                .setContentText(app.getString(R.string.polaris_show_waiting))
                .setCategory(Notification.CATEGORY_CALL)
                .setContentIntent(open)
                .setFullScreenIntent(open, true)
                .setAutoCancel(true)
                .setTimeoutAfter(REPEAT_MS)
                .build());
    }
}
