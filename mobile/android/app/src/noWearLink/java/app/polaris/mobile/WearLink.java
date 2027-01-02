package app.polaris.mobile;

import android.content.Context;

/** This build has no Google library, so it talks to no watch; a watch is added with the code it shows. */
final class WearLink {
    static void find(Context context) {}

    static String name() {
        return "";
    }

    static void send(Context context, String origin, String code) {}
}
