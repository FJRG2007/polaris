package app.polaris.mobile;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.graphics.drawable.Icon;
import android.os.Build;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/**
 * Where Allow and Deny on an agent's permission notification land: the same route the browser's buttons use, with the
 * session this phone holds. Not exported: only the notification's own PendingIntent reaches it. The server decides, and
 * says when the question expired or was already answered.
 */
public final class PermissionAnswer extends BroadcastReceiver {
    private static final String ACTION = "app.polaris.mobile.PERMISSION_ANSWER";

    static Notification.Action action(Context context, String origin, String requestId, String tag, String choice, int label) {
        Intent intent = new Intent(context, PermissionAnswer.class)
                .setAction(ACTION)
                .putExtra("origin", origin)
                .putExtra("requestId", requestId)
                .putExtra("tag", tag)
                .putExtra("choice", choice);
        PendingIntent pending = PendingIntent.getBroadcast(context, (requestId + choice).hashCode(), intent,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification.Action.Builder action = new Notification.Action.Builder(
                Icon.createWithResource(context, R.drawable.ic_notification), context.getString(label), pending);
        // Unlocked first: nobody answers from a locked phone left on a desk.
        if (Build.VERSION.SDK_INT >= 31) action.setAuthenticationRequired(true);
        return action.build();
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!ACTION.equals(intent.getAction())) return;
        String origin = intent.getStringExtra("origin");
        String requestId = intent.getStringExtra("requestId");
        String tag = intent.getStringExtra("tag");
        String choice = intent.getStringExtra("choice");
        if (requestId == null || !requestId.matches("[0-9a-f-]{36}") || tag == null
                || !("allow".equals(choice) || "deny".equals(choice)) || !SignInAnswer.known(context, origin)) {
            return;
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        manager.cancel(tag, NoticeService.NOTICE_ID);
        Context app = context.getApplicationContext();
        PendingResult pending = goAsync();
        new Thread(() -> {
            String refused = send(app, origin, requestId, choice);
            if (refused != null) {
                manager.notify(tag, NoticeService.RESULT_ID, new Notification.Builder(app, NoticeService.APPROVALS)
                        .setSmallIcon(R.drawable.ic_notification)
                        .setContentTitle(refused)
                        .setAutoCancel(true)
                        .build());
            }
            pending.finish();
        }, "permission-answer").start();
    }

    /** Null once taken, else what to say. */
    private static String send(Context context, String origin, String requestId, String choice) {
        String address = origin + "/api/agents/sessions/permission";
        try {
            HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
            try {
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(10_000);
                connection.setReadTimeout(10_000);
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setRequestProperty("Origin", origin);
                IpAccess.apply(context, connection);
                connection.setRequestProperty("User-Agent", AppAgent.of(context));
                String cookie = HostProfiles.cookieFor(context, address);
                if (cookie != null) connection.setRequestProperty("Cookie", cookie);
                byte[] body = new JSONObject().put("requestId", requestId).put("choice", choice)
                        .toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(body);
                }
                if (connection.getResponseCode() != 200) return context.getString(R.string.approval_failed);
                StringBuilder said = new StringBuilder();
                try (BufferedReader lines = new BufferedReader(new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = lines.readLine()) != null && said.length() < 4096) said.append(line);
                }
                JSONObject value = new JSONObject(said.toString()).getJSONObject("value");
                if (value.has("status")) return null;
                return value.optString("error", context.getString(R.string.approval_failed));
            } finally {
                connection.disconnect();
            }
        } catch (Exception failed) {
            return context.getString(R.string.approval_failed);
        }
    }
}
