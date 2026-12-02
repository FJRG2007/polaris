/**
 * Which venue the dashboard's hospitality screens work on (BUG-0194).
 *
 * The choice travels in the address (`?venue=<id>`), so a link, a reload and
 * the back button all keep it. It is picked in the app bar, beside the app
 * switcher, the way a Deploy project or a firewall scope is
 * (`screens/venue-picker.tsx`). When the address names none - a screen opened
 * from the rail - the last venue this person picked in this tab is used, then
 * the last one they picked on this browser (both kept under a key that carries
 * their account id, so two people sharing a till do not inherit each other's
 * venue), and with neither the server's default - the first venue - stands.
 *
 * Only a hint: every action still resolves the venue on the server, and a
 * linked device is held to its own whatever the browser sends (`ownVenue`,
 * `actorFor`).
 */

/** The query parameter the choice travels in. */
export const VENUE_PARAM = "venue";

/** Where the new-venue dialog is asked for: `?new=venue` on any screen. */
export const NEW_VENUE_PARAM = "new";
export const NEW_VENUE_VALUE = "venue";

/** A venue id as the schema stores it; anything else is not a choice. */
const VENUE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The localStorage key one account's last pick is kept under. */
export function venueMemoryKey(userId: string): string {
    return `hospitality:venue:${userId}`;
}

/** A value that can be sent as a venue id, or null. */
export function venueIdOrNull(value: string | null | undefined): string | null {
    return value && VENUE_ID.test(value) ? value.toLowerCase() : null;
}

/**
 * The venue asked for: the address wins, then this account's last pick in this
 * tab, then its last pick on this browser, then the pick an older screen kept
 * for the tab. Null leaves it to the server (its first venue). A linked device
 * never takes the address or a pick: it works on the venue it was linked to.
 */
export function pickVenue(from: { device: boolean; param: string | null; tab?: string | null; remembered: string | null; legacy: string | null }): string | null {
    if (from.device) return venueIdOrNull(from.legacy);
    return venueIdOrNull(from.param) ?? venueIdOrNull(from.tab) ?? venueIdOrNull(from.remembered) ?? venueIdOrNull(from.legacy);
}
