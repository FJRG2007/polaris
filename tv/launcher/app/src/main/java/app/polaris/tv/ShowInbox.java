package app.polaris.tv;

import android.app.Activity;
import android.content.Intent;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/**
 * Listens for what the TV's owner sends it to show (a file, their screen) while Home is in front: one request held
 * open against /api/tv/inbox, so it opens within a moment of being sent without polling. Only while Home is in
 * front, because Android lets an app open a screen only then.
 */
final class ShowInbox {

    /** How long the Polaris holds the request, and how long this waits for its answer. */
    static final int WAIT_S = 25;
    static final int READ_TIMEOUT_MS = (WAIT_S + 10) * 1000;
    private static final long RETRY_MS = 15_000;
    /** An instance without the route, or one refusing the key: asked again much later. */
    private static final long OLD_INSTANCE_MS = 5 * 60_000;
    /** The least between two asks, whatever the instance answers. */
    private static final long GAP_MS = 2_000;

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

    private Thread thread;
    /** This run's own cancel flag: it stays set after the thread is gone, so a late answer opens nothing. */
    private AtomicBoolean cancelled;

    /** Starts listening; does nothing on a TV with no Polaris, or when already listening. */
    void start(Activity home) {
        if (thread != null || !PolarisLink.connected(home)) return;
        AtomicBoolean run = new AtomicBoolean();
        cancelled = run;
        thread = new Thread(() -> listen(home, run), "polaris-show");
        thread.start();
    }

    /** Stops listening. An answer already on its way is ignored. */
    void stop() {
        if (cancelled != null) cancelled.set(true);
        if (thread != null) thread.interrupt();
        thread = null;
    }

    private static void listen(Activity home, AtomicBoolean cancelled) {
        PolarisLink link = PolarisLink.load(home);
        if (link == null) return;
        while (!cancelled.get()) {
            long pause = GAP_MS;
            try {
                PolarisFailover.Reply reply = link.inbox();
                if (cancelled.get()) return;
                // A 401 may pass (a key switched off and on again), so it is asked again, seldom.
                if (reply.status == 404 || reply.status == 401) pause = OLD_INSTANCE_MS;
                else if (!reply.ok()) pause = RETRY_MS;
                else {
                    Show show = parse(reply.body);
                    if (show != null) {
                        String url = link.showOrigin() + show.path;
                        String slot = link.slot;
                        home.runOnUiThread(() -> {
                            if (cancelled.get() || home.isFinishing()) return;
                            home.startActivity(new Intent(home, ShowActivity.class)
                                    .putExtra(ShowActivity.EXTRA_ID, show.id)
                                    .putExtra(ShowActivity.EXTRA_URL, url)
                                    .putExtra(ShowActivity.EXTRA_SLOT, slot));
                        });
                    }
                }
            } catch (IOException unreachable) {
                pause = RETRY_MS;
            }
            try {
                Thread.sleep(pause);
            } catch (InterruptedException stopped) {
                return;
            }
        }
    }
}
