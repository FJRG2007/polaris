package app.polaris.tv;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * What is playing, as this TV tells its Polaris (/api/tv/playing), and what comes back. No Android types: the
 * reading of the media sessions is {@link NowPlayingRun}.
 */
final class NowPlaying {

    /** How far a position may be from where it should be by now before it is told again (somebody sought). */
    static final long DRIFT_MS = 3_000;

    static final class Session {
        String app = "";
        String appName = "";
        String title = "";
        String subtitle = "";
        /** "playing", "paused" or "buffering". */
        String state = "paused";
        /** -1 when the app does not say. */
        long positionMs = -1;
        long durationMs = -1;
        float speed = 1f;
        /** How old the position was when it was read. */
        long ageMs;
        final List<String> actions = new ArrayList<>();
        /** Null without a picture. */
        String artworkId;
    }

    static final class Command {
        final String name;
        final String app;
        /** The position for "seek", the distance for "skip". */
        final long ms;

        Command(String name, String app, long ms) {
            this.name = name;
            this.app = app;
            this.ms = ms;
        }
    }

    private NowPlaying() {}

    /** The words for Android's PlaybackState numbers, or null for one that is not playing anything. */
    static String state(int playbackState) {
        switch (playbackState) {
            case 3: // playing
            case 4: // fast forwarding
            case 5: // rewinding
                return "playing";
            case 2:
                return "paused";
            case 6: // buffering
            case 8: // connecting
                return "buffering";
            default:
                return null;
        }
    }

    /** The buttons a PlaybackState's action mask allows. */
    static List<String> actions(long mask) {
        List<String> out = new ArrayList<>();
        boolean toggle = (mask & (1L << 9)) != 0;
        if (toggle || (mask & (1L << 2)) != 0) out.add("play");
        if (toggle || (mask & (1L << 1)) != 0) out.add("pause");
        if ((mask & (1L << 8)) != 0) out.add("seek");
        if ((mask & 1L) != 0) out.add("stop");
        return out;
    }

    static long skipTarget(long positionMs, long deltaMs, long durationMs) {
        long to = Math.max(0, positionMs + deltaMs);
        return durationMs > 0 ? Math.min(to, durationMs) : to;
    }

    /**
     * Whether the Polaris has to be told. A position that moved as its speed says it would is not news, and some
     * apps post one every second.
     */
    static boolean changed(Session sent, long sentAtMs, Session now, long nowMs) {
        if (sent == null || now == null) return sent != now;
        if (!sent.app.equals(now.app) || !sent.title.equals(now.title) || !sent.subtitle.equals(now.subtitle)
                || !sent.state.equals(now.state) || sent.durationMs != now.durationMs || sent.speed != now.speed
                || !sent.actions.equals(now.actions)
                || !String.valueOf(sent.artworkId).equals(String.valueOf(now.artworkId))) {
            return true;
        }
        if (now.positionMs < 0 || sent.positionMs < 0) return (now.positionMs < 0) != (sent.positionMs < 0);
        long expected = sent.positionMs;
        if ("playing".equals(sent.state)) expected += (long) ((nowMs - sentAtMs + sent.ageMs) * sent.speed);
        long actual = now.positionMs;
        if ("playing".equals(now.state)) actual += (long) (now.ageMs * now.speed);
        return Math.abs(actual - expected) > DRIFT_MS;
    }

    /** The report; {@code session} null when nothing plays, {@code artwork} null unless it was asked for. */
    static String body(Session session, String artwork) {
        try {
            if (session == null) return new JSONObject().put("session", JSONObject.NULL).toString();
            JSONObject out = new JSONObject()
                    .put("app", session.app)
                    .put("appName", clip(session.appName))
                    .put("title", clip(session.title))
                    .put("subtitle", clip(session.subtitle))
                    .put("state", session.state)
                    .put("positionMs", session.positionMs < 0 ? JSONObject.NULL : session.positionMs)
                    .put("durationMs", session.durationMs <= 0 ? JSONObject.NULL : session.durationMs)
                    .put("speed", (double) Math.max(-32f, Math.min(32f, session.speed)))
                    .put("ageMs", Math.max(0, session.ageMs))
                    .put("actions", new JSONArray(session.actions))
                    .put("artworkId", session.artworkId == null ? JSONObject.NULL : session.artworkId);
            if (artwork != null) out.put("artwork", artwork);
            return new JSONObject().put("session", out).toString();
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    /** At most what the instance takes. */
    private static String clip(String text) {
        return text.length() <= 300 ? text : text.substring(0, 300);
    }

    static boolean wantsArtwork(String reply) {
        try {
            return new JSONObject(reply).optBoolean("wantArtwork", false);
        } catch (JSONException notPolaris) {
            return false;
        }
    }

    /** False when the instance no longer knows what plays here (it restarted), so it is told again. */
    static boolean known(String reply) {
        try {
            return new JSONObject(reply).optBoolean("known", true);
        } catch (JSONException notPolaris) {
            return true;
        }
    }

    static List<Command> commands(String reply) {
        List<Command> out = new ArrayList<>();
        try {
            JSONArray list = new JSONObject(reply).optJSONArray("commands");
            if (list == null) return out;
            for (int i = 0; i < list.length(); i++) {
                JSONObject one = list.optJSONObject(i);
                if (one == null) continue;
                String name = one.optString("name");
                long ms = "seek".equals(name) ? one.optLong("positionMs", -1) : one.optLong("deltaMs", 0);
                if (name.equals("play") || name.equals("pause") || name.equals("stop")
                        || (name.equals("seek") && ms >= 0) || (name.equals("skip") && ms != 0)) {
                    out.add(new Command(name, one.optString("app"), ms));
                }
            }
        } catch (JSONException notPolaris) {
            out.clear();
        }
        return out;
    }
}
