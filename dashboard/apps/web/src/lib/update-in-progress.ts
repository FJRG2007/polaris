/**
 * Whether this device started an update of Polaris a moment ago.
 *
 * While an update rolls over, Polaris can stop answering for a few seconds, and
 * "can't reach Polaris" is the wrong thing to tell the person who pressed Update.
 * Settings marks the start here and clears it when the new build takes over; the
 * connection banner reads it. Kept in localStorage so every tab on the device knows,
 * and bounded in time so a mark that was never cleared stops speaking by itself.
 *
 * That covers only the device that pressed Update. Every other device - and this
 * one, for an update the schedule started - learns it from the server instead:
 * `/api/version` says `updating` while a run is under way, and every tab reads that
 * answer before the server goes quiet (`noteServerUpdating`).
 */

const KEY = "polaris.update.inProgress";
/** What the server last said, kept apart so its "no" never clears this device's own mark. */
const SERVER_KEY = "polaris.update.serverSaid";

/** Longer than any update this device would still be waiting on. */
const MAX_AGE_MS = 20 * 60 * 1000;

export function markUpdateInProgress(at: number = Date.now()): void {
    try {
        localStorage.setItem(KEY, String(at));
    } catch {
        // Storage refused (a private window): the banner then says "unreachable",
        // which is still true.
    }
}

export function clearUpdateInProgress(): void {
    try {
        localStorage.removeItem(KEY);
    } catch {
        // As above.
    }
}

/** What `/api/version` answered about an update under way. Never throws. */
export function noteServerUpdating(updating: boolean, now: number = Date.now()): void {
    try {
        if (!updating) {
            localStorage.removeItem(SERVER_KEY);
            return;
        }
        // The first time it said so is kept, so the age bound counts from the start.
        if (!fresh(localStorage.getItem(SERVER_KEY), now)) localStorage.setItem(SERVER_KEY, String(now));
    } catch {
        // As above.
    }
}

function fresh(raw: string | null, now: number): boolean {
    const at = Number(raw);
    return Number.isFinite(at) && at > 0 && now - at < MAX_AGE_MS;
}

export function updateInProgress(now: number = Date.now()): boolean {
    try {
        return fresh(localStorage.getItem(KEY), now) || fresh(localStorage.getItem(SERVER_KEY), now);
    } catch {
        return false;
    }
}
