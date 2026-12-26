package app.polaris.tv;

import android.content.Context;
import android.content.SharedPreferences;

import java.util.ArrayList;
import java.util.List;

/**
 * Which Polaris account each profile uses. A TV holds several links, one per "slot": {@link #SHARED} is the TV's
 * own account (the single link a TV had before profiles could have theirs, stored where it always was), and a
 * profile's id is that profile's own. The choice sits in the profiles prefs; unset, an adult uses the TV's account
 * and a kids profile uses none. The rules are pure so they are tested off the TV.
 */
final class TvAccounts {
    /** The slot of the TV's account. */
    static final String SHARED = "";
    private static final String MODE_PREFIX = "account_";

    /** In the order the choice is offered. */
    enum Mode { OWN, SHARED, NONE }

    private TvAccounts() {
    }

    // ---- Pure ----

    static Mode mode(Profiles.Profile profile, String stored) {
        for (Mode mode : Mode.values()) if (mode.name().equals(stored)) return mode;
        return profile != null && profile.kids ? Mode.NONE : Mode.SHARED;
    }

    /** The slot a profile reads through, or null when it uses no account. No profile yet is the TV's account. */
    static String slot(Profiles.Profile profile, Mode mode) {
        if (profile == null) return SHARED;
        if (mode == Mode.NONE) return null;
        return mode == Mode.OWN ? profile.id : SHARED;
    }

    /**
     * The link for what is the TV's rather than a person's (its own updates, the catalog): the TV's account, else
     * the active profile's, else any other that is connected. Null when none is.
     */
    static String deviceSlot(String active, List<String> connected) {
        if (connected.contains(SHARED)) return SHARED;
        if (active != null && connected.contains(active)) return active;
        return connected.isEmpty() ? null : connected.get(0);
    }

    /** A per-slot name; the TV's account keeps the name used before slots, so nothing has to move. */
    static String scoped(String base, String slot) {
        return slot == null || slot.isEmpty() ? base : base + "_" + slot;
    }

    // ---- On the TV ----

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(Profiles.PREFS, Context.MODE_PRIVATE);
    }

    static Mode mode(Context ctx, Profiles.Profile profile) {
        return mode(profile, profile == null ? null : prefs(ctx).getString(MODE_PREFIX + profile.id, null));
    }

    static void setMode(Context ctx, String profileId, Mode mode) {
        prefs(ctx).edit().putString(MODE_PREFIX + profileId, mode.name()).commit();
    }

    /** Back to the default for that profile. */
    static void clearMode(Context ctx, String profileId) {
        prefs(ctx).edit().remove(MODE_PREFIX + profileId).commit();
    }

    /** The slot of whoever is watching, or null when their profile uses no account. */
    static String activeSlot(Context ctx) {
        Profiles.Profile profile = ProfileSession.active(ctx);
        return slot(profile, mode(ctx, profile));
    }

    /** Every slot this TV could hold a link in. */
    static List<String> slots(Context ctx) {
        List<String> out = new ArrayList<>();
        out.add(SHARED);
        for (Profiles.Profile profile : Profiles.load(ctx)) out.add(profile.id);
        return out;
    }
}
