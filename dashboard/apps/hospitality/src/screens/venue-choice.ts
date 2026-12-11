/**
 * The venue the screens on this page ask for, read in the browser (see
 * `model/venue-choice`). The dashboard's frame carries the key this account's
 * last pick is kept under (`data-hospitality-venue-key`); a linked device's
 * page has no such frame and keeps to the venue it was linked to.
 */

import { pickVenue, venueIdOrNull, VENUE_PARAM } from "../model/venue-choice";

/** The attribute the dashboard's frame names this account's memory key in. */
export const VENUE_KEY_ATTRIBUTE = "data-hospitality-venue-key";

/** The tab-scoped pick older screens kept, read as a last resort. */
const LEGACY_KEY = "hospitality:venue";

/** This account's memory key on this page, or null on a linked device's. */
export function memoryKey(): string | null {
    if (typeof document === "undefined") return null;
    return document.querySelector(`[${VENUE_KEY_ATTRIBUTE}]`)?.getAttribute(VENUE_KEY_ATTRIBUTE) || null;
}

function stored(storage: () => Storage, key: string | null): string | null {
    if (!key) return null;
    try {
        const raw = storage().getItem(key);
        return raw ? (JSON.parse(raw) as string) : null;
    } catch {
        return null;
    }
}

/** The venue id this page works on, or null for the server's first venue. */
export function chosenVenue(): string | null {
    if (typeof window === "undefined") return null;
    const key = memoryKey();
    return pickVenue({
        device: key === null,
        param: new URLSearchParams(window.location.search).get(VENUE_PARAM),
        tab: stored(() => window.sessionStorage, key),
        remembered: stored(() => window.localStorage, key),
        legacy: stored(() => window.sessionStorage, LEGACY_KEY)
    });
}

/** Keeps `id` as this account's pick in this tab and on this browser. Never throws. */
export function rememberVenue(id: string): void {
    const venue = venueIdOrNull(id);
    if (!venue) return;
    const key = memoryKey();
    try {
        if (key) {
            window.sessionStorage.setItem(key, JSON.stringify(venue));
            window.localStorage.setItem(key, JSON.stringify(venue));
        }
        window.sessionStorage.setItem(LEGACY_KEY, JSON.stringify(venue));
    } catch {
        // Private windows and full storage: the address still carries the choice.
    }
}

/** The address of the screen at `pathname` with the venue `id` chosen. */
export function venueHref(pathname: string, search: string, id: string): string {
    const params = new URLSearchParams(search);
    params.set(VENUE_PARAM, id);
    params.delete("new");
    return `${pathname}?${params.toString()}`;
}
