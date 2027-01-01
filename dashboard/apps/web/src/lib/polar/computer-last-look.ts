/**
 * The newest picture of a task on a computer, for the card in its chat. Held in
 * this process for a few minutes and never stored: after a restart, or later,
 * the card shows the steps alone.
 *
 * Server-only.
 */

const KEEP_MS = 10 * 60_000;
/** Most tasks held at once; the oldest goes first. */
const MOST = 200;

const held = new Map<string, { data: string; at: number }>();

const keyOf = (userId: string, threadId: string) => `${userId}:${threadId}`;

export function rememberLook(userId: string, threadId: string, data: string, now = Date.now()): void {
    const key = keyOf(userId, threadId);
    held.delete(key);
    held.set(key, { data, at: now });
    for (const [oldest, entry] of held) {
        if (held.size <= MOST && now - entry.at < KEEP_MS) break;
        held.delete(oldest);
    }
}

/** This person's own task's picture, or null. */
export function lastLook(userId: string, threadId: string, now = Date.now()): string | null {
    const entry = held.get(keyOf(userId, threadId));
    return entry && now - entry.at < KEEP_MS ? entry.data : null;
}
