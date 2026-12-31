package app.polaris.mobile;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * What `GET /api/mobile/controls` lists, and what one press on it does. The same rule as the iPhone widgets
 * (`Control.primaryAction`). Pure, so it is tested off the phone.
 */
final class Controls {
    private static final String ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

    private Controls() {
    }

    static final class Control {
        final String id;
        final String kind;
        final String name;
        final String state;
        final boolean favorite;
        final List<String> actions;

        Control(String id, String kind, String name, String state, boolean favorite, List<String> actions) {
            this.id = id;
            this.kind = kind;
            this.name = name;
            this.state = state;
            this.favorite = favorite;
            this.actions = actions;
        }

        /** What one press does, or null when there is nothing to press. */
        String primary() {
            if (actions.contains("run")) return "run";
            if ("scene".equals(kind)) return offered("on".equals(state) ? "turn-off" : "turn-on");
            if (actions.contains("unlock") || actions.contains("lock")) {
                String next = "locked".equals(state) ? "unlock" : "lock";
                if (actions.contains(next)) return next;
            }
            if (actions.contains("turn-on")) {
                return "on".equals(state) && actions.contains("turn-off") ? "turn-off" : "turn-on";
            }
            return offered("open");
        }

        /** The action that lets somebody in, when this has one. */
        String entry() {
            return actions.contains("unlock") ? "unlock" : offered("open");
        }

        private String offered(String action) {
            return actions.contains(action) ? action : null;
        }
    }

    /** Opening and unlocking: only after the phone recognized its owner. */
    static boolean isProtected(String action) {
        return "unlock".equals(action) || "open".equals(action);
    }

    static boolean isId(String value) {
        return value != null && value.matches(ID);
    }

    /** The list in a server answer; rows that are not what they should be are left out. */
    static List<Control> parse(JSONObject body) {
        List<Control> controls = new ArrayList<>();
        JSONArray rows = body.optJSONArray("controls");
        if (rows == null) return controls;
        for (int at = 0; at < rows.length(); at++) {
            JSONObject row = rows.optJSONObject(at);
            if (row == null || !isId(row.optString("id")) || row.optString("name").isEmpty()) continue;
            List<String> actions = new ArrayList<>();
            JSONArray offered = row.optJSONArray("actions");
            for (int index = 0; offered != null && index < offered.length(); index++) {
                actions.add(offered.optString(index));
            }
            controls.add(new Control(row.optString("id"), row.optString("kind", "device"), row.optString("name"),
                    row.isNull("state") ? null : row.optString("state"), row.optBoolean("favorite"), actions));
        }
        return controls;
    }

    /** `polaris://places/action?device=<id>&action=unlock`, what a written tag holds: {id, action}, or null. */
    static String[] readDoorLink(String value) {
        if (value == null || value.length() > 512) return null;
        URI link;
        try {
            link = new URI(value);
        } catch (Exception malformed) {
            return null;
        }
        if (!"polaris".equalsIgnoreCase(link.getScheme()) || !"places".equalsIgnoreCase(link.getHost())
                || !"/action".equals(link.getPath()) || link.getQuery() == null) {
            return null;
        }
        String device = null;
        String action = null;
        for (String pair : link.getQuery().split("&")) {
            if (pair.startsWith("device=")) device = pair.substring(7).toLowerCase(java.util.Locale.ROOT);
            if (pair.startsWith("action=")) action = pair.substring(7);
        }
        return isId(device) && isProtected(action) ? new String[] {device, action} : null;
    }

    static String doorLink(String device, String action) {
        return "polaris://places/action?device=" + device + "&action=" + action;
    }
}
