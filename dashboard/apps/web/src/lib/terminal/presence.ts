/**
 * Whether a terminal's row still means a socket: the relay and the list both
 * read it this way.
 */

/** A connected terminal's row is refreshed every minute by the sidecar holding
 *  it; one older than this belongs to a container that went without saying. */
export const PRESENCE_STALE_MS = 3 * 60_000;

/** The node holding a terminal, or null when there is none that still answers. */
export function liveNode(
    row: { relayNode: string | null; lastSeenAt: Date | null },
    now = Date.now()
): string | null {
    if (!row.relayNode || !row.lastSeenAt) return null;
    return now - row.lastSeenAt.getTime() > PRESENCE_STALE_MS ? null : row.relayNode;
}
