package app.polaris.tv;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.List;

/**
 * Tells the connected Polaris what is playing on this TV, and carries out what comes back. Runs inside
 * {@link GuardRevival}: reading other apps' media sessions is what a notification listener is allowed, and no
 * notification is read. Nothing is asked of the instance while nothing plays.
 */
final class NowPlayingRun {

    private static final String KEY = "now_playing";
    /** The least between two reports, which keeps under the instance's limit however an app behaves. */
    private static final long GAP_MS = 2_500;
    private static final long RETRY_MS = 15_000;
    private static final int ARTWORK_PX = 320;
    private static final int ARTWORK_MAX_CHARS = 200_000;

    private static NowPlayingRun running;

    private final Context context;
    private final ComponentName listener;
    private final HandlerThread thread = new HandlerThread("polaris-playing");
    private final Handler handler;
    private final MediaSessionManager sessions;
    private final List<MediaController> watched = new ArrayList<>();
    private final MediaController.Callback onSession = new MediaController.Callback() {
        @Override
        public void onPlaybackStateChanged(PlaybackState state) {
            schedule(0);
        }

        @Override
        public void onMetadataChanged(MediaMetadata metadata) {
            schedule(0);
        }

        @Override
        public void onSessionDestroyed() {
            schedule(0);
        }
    };
    private final MediaSessionManager.OnActiveSessionsChangedListener onSessions = this::watch;
    private final Runnable publish = this::publish;

    private NowPlaying.Session sent;
    private long sentAt;
    private String artwork;
    private Bitmap artworkOf;
    private String artworkId;
    private volatile boolean stopped;
    private Thread commands;
    /** Whether something is playing that commands may be waiting for. */
    private volatile boolean listening;

    private NowPlayingRun(Context context) {
        this.context = context.getApplicationContext();
        listener = new ComponentName(context, GuardRevival.class);
        sessions = context.getSystemService(MediaSessionManager.class);
        thread.start();
        handler = new Handler(thread.getLooper());
    }

    static boolean enabled(Context context) {
        return context.getSharedPreferences(Config.SETTINGS_NAME, Context.MODE_PRIVATE).getBoolean(KEY, true);
    }

    static void setEnabled(Context context, boolean on) {
        context.getSharedPreferences(Config.SETTINGS_NAME, Context.MODE_PRIVATE).edit().putBoolean(KEY, on).apply();
        NowPlayingRun run = running;
        if (run != null) run.schedule(0);
    }

    /** Whether Android lets this app read what plays. */
    static boolean granted(Context context) {
        String list = Settings.Secure.getString(context.getContentResolver(), "enabled_notification_listeners");
        if (list == null) return false;
        ComponentName wanted = new ComponentName(context, GuardRevival.class);
        for (String entry : list.split(":")) {
            if (wanted.equals(ComponentName.unflattenFromString(entry))) return true;
        }
        return false;
    }

    static synchronized void start(Context context) {
        if (running != null) return;
        NowPlayingRun run = new NowPlayingRun(context);
        if (run.sessions == null) {
            run.thread.quit();
            return;
        }
        try {
            run.sessions.addOnActiveSessionsChangedListener(run.onSessions, run.listener, run.handler);
        } catch (SecurityException notGranted) {
            run.thread.quit();
            return;
        }
        running = run;
        run.handler.post(() -> run.watch(run.active()));
    }

    static synchronized void stop() {
        NowPlayingRun run = running;
        if (run == null) return;
        running = null;
        run.stopped = true;
        run.listening = false;
        run.sessions.removeOnActiveSessionsChangedListener(run.onSessions);
        if (run.commands != null) run.commands.interrupt();
        run.handler.post(() -> run.watch(null));
        run.thread.quitSafely();
    }

    private List<MediaController> active() {
        try {
            return sessions.getActiveSessions(listener);
        } catch (SecurityException revoked) {
            return new ArrayList<>();
        }
    }

    private void watch(List<MediaController> controllers) {
        for (MediaController controller : watched) controller.unregisterCallback(onSession);
        watched.clear();
        if (controllers == null || stopped) return;
        for (MediaController controller : controllers) {
            controller.registerCallback(onSession, handler);
            watched.add(controller);
        }
        schedule(0);
    }

    private void schedule(long delayMs) {
        handler.removeCallbacks(publish);
        long wait = Math.max(delayMs, sentAt + GAP_MS - SystemClock.elapsedRealtime());
        handler.postDelayed(publish, Math.max(0, wait));
    }

    /** The one to show: the first that plays or loads, else the first paused one. The list comes by priority. */
    private MediaController current() {
        MediaController paused = null;
        for (MediaController controller : watched) {
            PlaybackState state = controller.getPlaybackState();
            String word = state == null ? null : NowPlaying.state(state.getState());
            if (word == null) continue;
            if (!"paused".equals(word)) return controller;
            if (paused == null) paused = controller;
        }
        return paused;
    }

    private NowPlaying.Session read(MediaController controller) {
        PlaybackState state = controller == null ? null : controller.getPlaybackState();
        if (state == null || NowPlaying.state(state.getState()) == null) return null;
        NowPlaying.Session session = new NowPlaying.Session();
        session.app = controller.getPackageName();
        session.appName = appName(session.app);
        session.state = NowPlaying.state(state.getState());
        session.positionMs = state.getPosition();
        session.speed = state.getPlaybackSpeed();
        long updated = state.getLastPositionUpdateTime();
        session.ageMs = updated > 0 ? Math.max(0, SystemClock.elapsedRealtime() - updated) : 0;
        session.actions.addAll(NowPlaying.actions(state.getActions()));
        MediaMetadata metadata = controller.getMetadata();
        if (metadata != null) {
            session.title = first(metadata, MediaMetadata.METADATA_KEY_DISPLAY_TITLE, MediaMetadata.METADATA_KEY_TITLE);
            session.subtitle = first(metadata, MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE,
                    MediaMetadata.METADATA_KEY_ARTIST, MediaMetadata.METADATA_KEY_ALBUM);
            session.durationMs = metadata.getLong(MediaMetadata.METADATA_KEY_DURATION);
        }
        session.artworkId = picture(metadata);
        return session;
    }

    private static String first(MediaMetadata metadata, String... keys) {
        for (String key : keys) {
            CharSequence text = metadata.getText(key);
            if (text != null && text.length() > 0) return text.toString();
        }
        return "";
    }

    private String appName(String app) {
        PackageManager packages = context.getPackageManager();
        try {
            return packages.getApplicationLabel(packages.getApplicationInfo(app, 0)).toString();
        } catch (PackageManager.NameNotFoundException hidden) {
            return "";
        }
    }

    /** The session's picture as a small JPEG, and its name; only pictures the app handed over, never a fetched one. */
    private String picture(MediaMetadata metadata) {
        Bitmap bitmap = null;
        if (metadata != null) {
            bitmap = metadata.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART);
            if (bitmap == null) bitmap = metadata.getBitmap(MediaMetadata.METADATA_KEY_ART);
            if (bitmap == null) bitmap = metadata.getBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON);
        }
        if (bitmap == null) {
            artworkOf = null;
            artwork = null;
            artworkId = null;
            return null;
        }
        if (artworkOf != null && artworkOf.sameAs(bitmap)) return artworkId;
        artworkOf = bitmap;
        artwork = null;
        artworkId = null;
        int longest = Math.max(bitmap.getWidth(), bitmap.getHeight());
        if (longest <= 0) return null;
        float scale = Math.min(1f, (float) ARTWORK_PX / longest);
        Bitmap small = Bitmap.createScaledBitmap(bitmap, Math.max(1, Math.round(bitmap.getWidth() * scale)),
                Math.max(1, Math.round(bitmap.getHeight() * scale)), true);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        small.compress(Bitmap.CompressFormat.JPEG, 80, out);
        String encoded = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        if (encoded.length() > ARTWORK_MAX_CHARS) return null;
        try {
            StringBuilder id = new StringBuilder();
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(out.toByteArray());
            for (int i = 0; i < 8; i++) id.append(String.format(java.util.Locale.ROOT, "%02x", digest[i]));
            artwork = encoded;
            artworkId = id.toString();
        } catch (NoSuchAlgorithmException impossible) {
            return null;
        }
        return artworkId;
    }

    private void publish() {
        if (stopped) return;
        if (!PolarisLink.connected(context)) {
            sent = null;
            listening = false;
            return;
        }
        NowPlaying.Session session = enabled(context) ? read(current()) : null;
        long now = SystemClock.elapsedRealtime();
        if (!NowPlaying.changed(sent, sentAt, session, now)) return;
        // Opening the link reads the sealed key, so only once there is something to say.
        PolarisLink link = PolarisLink.load(context);
        if (link == null) return;
        sentAt = now;
        try {
            PolarisFailover.Reply reply = link.reportPlaying(NowPlaying.body(session, null));
            if (reply.ok() && session != null && NowPlaying.wantsArtwork(reply.body) && artwork != null) {
                reply = link.reportPlaying(NowPlaying.body(session, artwork));
            }
            // An instance without the route, or refusing the key: said again only when something else changes.
            if (!reply.ok() && reply.status != 404 && reply.status != 401) {
                schedule(RETRY_MS);
                return;
            }
            sent = session;
            listening = session != null && reply.ok();
            if (listening) listen();
        } catch (IOException unreachable) {
            schedule(RETRY_MS);
        }
    }

    /** One thread holding one request open for as long as something plays. */
    private synchronized void listen() {
        if (commands != null && commands.isAlive()) return;
        commands = new Thread(() -> {
            PolarisLink link = PolarisLink.load(context);
            while (link != null && listening && !stopped) {
                long pause = GAP_MS / 2;
                try {
                    PolarisFailover.Reply reply = link.playingCommands();
                    if (reply.status == 404 || reply.status == 401) return;
                    if (!reply.ok()) pause = RETRY_MS;
                    else {
                        List<NowPlaying.Command> asked = NowPlaying.commands(reply.body);
                        boolean known = NowPlaying.known(reply.body);
                        handler.post(() -> {
                            for (NowPlaying.Command command : asked) run(command);
                            if (!known) {
                                sent = null;
                                schedule(0);
                            }
                        });
                    }
                } catch (IOException unreachable) {
                    pause = RETRY_MS;
                }
                try {
                    Thread.sleep(pause);
                } catch (InterruptedException ended) {
                    return;
                }
            }
        }, "polaris-playing-commands");
        commands.start();
    }

    private void run(NowPlaying.Command command) {
        MediaController controller = current();
        // What it was meant for has gone: the next app is not told to do it.
        if (stopped || !enabled(context) || controller == null || !controller.getPackageName().equals(command.app)) {
            return;
        }
        MediaController.TransportControls controls = controller.getTransportControls();
        switch (command.name) {
            case "play":
                controls.play();
                break;
            case "pause":
                controls.pause();
                break;
            case "stop":
                controls.stop();
                break;
            case "seek":
                controls.seekTo(command.ms);
                break;
            case "skip":
                NowPlaying.Session session = read(controller);
                if (session == null || session.positionMs < 0) break;
                long at = session.positionMs
                        + ("playing".equals(session.state) ? (long) (session.ageMs * session.speed) : 0);
                controls.seekTo(NowPlaying.skipTarget(at, command.ms, session.durationMs));
                break;
            default:
                break;
        }
    }
}
