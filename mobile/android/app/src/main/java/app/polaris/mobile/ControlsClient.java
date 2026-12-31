package app.polaris.mobile;

import android.content.Context;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONObject;

/**
 * The controls of the Polaris open in the app, asked as its signed-in session. The last list is kept, so a widget or a
 * tile draws at once. Every call but `cached` goes to the network: never on the main thread.
 */
final class ControlsClient {
    private static final String PREFS = "controls";
    private static final int MOST_BYTES = 256 * 1024;

    private ControlsClient() {
    }

    static List<Controls.Control> cached(Context context) {
        try {
            String kept = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("list", "{}");
            return Controls.parse(new JSONObject(kept));
        } catch (Exception unreadable) {
            return new ArrayList<>();
        }
    }

    static Controls.Control find(List<Controls.Control> controls, String id) {
        for (Controls.Control control : controls) {
            if (control.id.equals(id)) return control;
        }
        return null;
    }

    /** Read again and kept. A signed-out phone forgets the list and says so. */
    static List<Controls.Control> refresh(Context context) throws Exception {
        String origin = ServerStore.origin(context);
        if (origin == null) throw signedOut(context);
        PolarisHttp.Answer answer =
                PolarisHttp.request(context, origin + "/api/mobile/controls", "GET", null, MOST_BYTES);
        if (answer.status == 401 || answer.status == 403) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply();
            throw signedOut(context);
        }
        JSONObject body = read(context, answer);
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("list", body.toString()).apply();
        return Controls.parse(body);
    }

    /**
     * Do one thing. Opening and unlocking are signed with the phone's key against a challenge for that action, so call
     * this only once the owner has been recognized. Answers with the instance's sentence.
     */
    static String run(Context context, String id, String kind, String action) throws Exception {
        String origin = ServerStore.origin(context);
        if (origin == null) throw signedOut(context);
        String address = origin + "/api/mobile/controls/run";
        JSONObject asked = new JSONObject().put("id", id).put("kind", kind).put("action", action);
        if (Controls.isProtected(action)) {
            String key = DeviceKey.publicKey();
            JSONObject register = new JSONObject().put("publicKey", key).put("platform", "android");
            read(context, PolarisHttp.request(
                    context, origin + "/api/mobile/device-key", "POST", register.toString(), MOST_BYTES));
            String query = "?id=" + id + "&kind=" + kind + "&action=" + action;
            String challenge = read(context,
                    PolarisHttp.request(context, address + query, "GET", null, MOST_BYTES)).getString("challenge");
            asked.put("proof", new JSONObject()
                    .put("challenge", challenge)
                    .put("publicKey", key)
                    .put("signature", DeviceKey.sign("control-run:" + action + ":" + id + ":" + challenge)));
        }
        return read(context, PolarisHttp.request(context, address, "POST", asked.toString(), MOST_BYTES))
                .optString("text");
    }

    private static PolarisHttp.Refused signedOut(Context context) {
        return new PolarisHttp.Refused(401, context.getString(R.string.door_signed_out));
    }

    /** The body of a good answer, else the instance's own sentence thrown. */
    private static JSONObject read(Context context, PolarisHttp.Answer answer) throws Exception {
        if (answer.status == 401) throw signedOut(context);
        if (answer.status >= 400) {
            throw new PolarisHttp.Refused(answer.status, answer.error(context.getString(R.string.controls_failed)));
        }
        return answer.body.length == 0 ? new JSONObject() : answer.json();
    }
}
