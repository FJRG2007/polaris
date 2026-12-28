/**
 * The live feeds a tab follows on every screen, carried over one connection.
 *
 * A browser opens at most six connections to an origin over HTTP/1.1, which is
 * what a Polaris reached without TLS speaks. These feeds each held one for the
 * life of the tab, and a call's own stream held another, so a page in a call had
 * a single connection left for everything else: each read and each script waited
 * behind the one before it, and the caller saw somebody answer a second late.
 */

/** Where the merged feeds are read. */
export const LIVE_PATH = "/api/live";

/** The feeds that may share that connection: unnamed `data` frames only. */
export const FEED_PATHS = [
    "/api/access/stream",
    "/api/chat/stream",
    "/api/mail/stream",
    "/api/notifications/stream"
] as const;

export type FeedPath = (typeof FEED_PATHS)[number];

/** The event name a feed's frames carry: its place in the request. */
export function feedEvent(index: number): string {
    return `f${index}`;
}

/** The event naming the index of a feed the server would not open. */
export const REFUSED_EVENT = "refused";

/** The feed a path (with or without its query) asks for, or null. */
export function feedOf(path: string): FeedPath | null {
    const pathname = path.split("?")[0];
    return FEED_PATHS.find((feed) => feed === pathname) ?? null;
}
