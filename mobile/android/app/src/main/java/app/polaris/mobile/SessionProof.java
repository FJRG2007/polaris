package app.polaris.mobile;

import android.content.Context;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * Tells the instance that the session the page is signed in with lives on this phone, by signing a challenge
 * with the phone's own key (`/api/mobile/session-device`). The instance then counts that session as a device
 * the account trusts - for an access rule that lets a VPN through only on a trusted device - and nothing a
 * browser tab could send does the same.
 *
 * In the background, once per signed-in session the app has seen: a page that finished loading asks, and a
 * session already proven, or a page not signed in, costs nothing more.
 */
final class SessionProof {
    private SessionProof() {
    }

    /** The sessions already proven in this run, by origin and cookie. Held only in memory. */
    private static final Set<String> PROVEN = new HashSet<>();
    private static final Set<String> ASKING = new HashSet<>();
    /** When a session's proof last failed: not asked again for a while, so a page that is not signed in, or an
     *  instance without the route, is not asked on every page. */
    private static final Map<String, Long> FAILED = new HashMap<>();
    private static final long RETRY_AFTER_MS = 10 * 60_000L;

    /** Prove the session `origin`'s cookies carry, unless it already was. Any thread. */
    static void ensure(Context context, String origin) {
        Context app = context.getApplicationContext();
        String cookie = HostProfiles.cookieFor(app, origin + "/");
        if (cookie == null || cookie.isEmpty()) return;
        String key = origin + "\n" + cookie.hashCode();
        synchronized (PROVEN) {
            Long failed = FAILED.get(key);
            if (failed != null && System.currentTimeMillis() - failed < RETRY_AFTER_MS) return;
            if (PROVEN.contains(key) || !ASKING.add(key)) return;
        }
        new Thread(() -> {
            boolean proven = false;
            try {
                PolarisHttp.signed(app, origin, origin + "/api/mobile/session-device", "session-device", "session", "", 64 * 1024);
                proven = true;
            } catch (Exception ignored) {
                // Not signed in, an older instance without the route, or offline: asked again after a while.
            } finally {
                synchronized (PROVEN) {
                    ASKING.remove(key);
                    if (proven) PROVEN.add(key);
                    else FAILED.put(key, System.currentTimeMillis());
                }
            }
        }, "session-proof").start();
    }
}
