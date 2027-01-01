package app.polaris.mobile;

import android.content.Context;
import com.google.android.gms.wearable.Node;
import com.google.android.gms.wearable.Wearable;
import java.nio.charset.StandardCharsets;

/**
 * The Wear OS watch beside this phone: the page asks whether there is one, and hands it a one-use code from which the
 * watch gets its own key. The phone's session never goes to the watch.
 */
final class WearLink {
    private static volatile String node = "";

    /** Looks for a watch; the answer is kept for the page, which cannot wait. */
    static void find(Context context) {
        Wearable.getNodeClient(context).getConnectedNodes().addOnSuccessListener(nodes -> {
            String found = "";
            for (Node one : nodes) if (one.isNearby()) found = one.getId();
            node = found;
        });
    }

    static String name() {
        return node.isEmpty() ? "" : "Wear OS watch";
    }

    static void send(Context context, String origin, String code) {
        if (node.isEmpty() || origin == null || code == null || code.length() > 256) return;
        Wearable.getMessageClient(context).sendMessage(node, "/polaris/pair", (origin + "\n" + code).getBytes(StandardCharsets.UTF_8));
    }
}
