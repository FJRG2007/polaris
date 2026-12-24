/**
 * When GitHub last said anything to this instance, so a repository that is on
 * but never hears from GitHub can be told apart from one that is simply quiet.
 *
 * Kept in the settings store: one instance-wide time, and one per repository that
 * is enabled. Writes are throttled in memory, so a busy repository costs a write
 * every few minutes, not one per event.
 */

import { getSetting, setSetting } from "@/lib/setting-store";

const WRITE_EVERY_MS = 5 * 60_000;
const ANY_KEY = "agents.webhook.seen";
const WATCHING_KEY = "agents.webhook.watching";
const repoKey = (fullName: string) => `agents.webhook.seen.${fullName.toLowerCase()}`;

const lastWrite = new Map<string, number>();

async function stamp(key: string, now: number): Promise<void> {
    if ((lastWrite.get(key) ?? 0) + WRITE_EVERY_MS > now) return;
    lastWrite.set(key, now);
    await setSetting(key, new Date(now).toISOString());
}

/** Note that an event arrived, and for which enabled repository when it did. */
export async function recordWebhookSeen(
    repoFullName: string | null,
    now = Date.now()
): Promise<void> {
    try {
        await stamp(ANY_KEY, now);
        if (repoFullName) await stamp(repoKey(repoFullName), now);
    } catch {
        // Bookkeeping about a webhook must never fail the webhook.
    }
}

function parse(raw: string | null): Date | null {
    if (!raw) return null;
    const time = new Date(raw);
    return Number.isNaN(time.getTime()) ? null : time;
}

/** The last time any event arrived, or null when none has since this was added. */
export async function readWebhookSeen(): Promise<Date | null> {
    return parse(await getSetting(ANY_KEY));
}

/** The last time an event about this repository arrived. */
export async function readRepoWebhookSeen(repoFullName: string): Promise<Date | null> {
    return parse(await getSetting(repoKey(repoFullName)));
}

/**
 * Since when this instance has been keeping the time above: the first time it is
 * asked, recorded then. Silence is only measured from here, so an install that
 * predates the record is not told GitHub has never spoken.
 */
export async function readWebhookWatchingSince(now = Date.now()): Promise<Date> {
    const stored = parse(await getSetting(WATCHING_KEY));
    if (stored) return stored;
    const since = new Date(now);
    await setSetting(WATCHING_KEY, since.toISOString());
    return since;
}
