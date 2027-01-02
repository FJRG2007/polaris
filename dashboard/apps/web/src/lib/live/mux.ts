/**
 * The browser half of `feeds.ts`: each follower gets something that behaves like
 * its own `EventSource`, and all of them are one.
 */

import { feedEvent, LIVE_PATH, REFUSED_EVENT } from "./feeds";
import { onResume } from "./resume";

/** The part of `EventSource` a follower of a feed uses. */
export interface FeedSource {
    onopen: (() => void) | null;
    onmessage: ((event: MessageEvent<string>) => void) | null;
    onerror: (() => void) | null;
    close: () => void;
}

const followers = new Map<FeedSource, string>();
let connection: EventSource | null = null;
/** The paths the open connection asked for, in its order. */
let carried: readonly string[] = [];
let scheduled = false;
/** How many times in a row the browser gave up on the connection, which paces the next try. */
let failures = 0;
const RETRY_MS = 1_000;
const MOST_RETRY_MS = 30_000;

/**
 * How long to wait before opening a stream the browser gave up on. A web
 * container being replaced answers 502 for a moment, `EventSource` never tries
 * again after that, and every screen stayed deaf until it was reloaded.
 */
export function streamRetryDelay(failed: number): number {
    const delay = Math.min(RETRY_MS * 2 ** failed, MOST_RETRY_MS);
    return delay / 2 + Math.random() * (delay / 2);
}

function followersOf(path: string): FeedSource[] {
    return [...followers].filter(([, followed]) => followed === path).map(([source]) => source);
}

/**
 * Open a connection for what is followed now. Gathered over a turn, so the feeds
 * a page subscribes to as it mounts are asked for once.
 */
function connect(): void {
    scheduled = false;
    const wanted = [...new Set(followers.values())].sort();
    // A connection the browser gave up on (a non-200 answer) is replaced, as a new `EventSource` would be.
    if (connection && connection.readyState !== 2 && wanted.join("\n") === carried.join("\n")) return;
    connection?.close();
    connection = null;
    carried = wanted;
    if (wanted.length === 0) return;
    const opened = new EventSource(`${LIVE_PATH}?${wanted.map((path) => `feed=${encodeURIComponent(path)}`).join("&")}`);
    opened.onopen = () => {
        failures = 0;
        for (const source of [...followers.keys()]) source.onopen?.();
    };
    opened.onerror = () => {
        for (const source of [...followers.keys()]) source.onerror?.();
        // Closed for good (a non-200 answer): `connect` replaces it.
        if (opened.readyState === 2 && connection === opened) setTimeout(schedule, streamRetryDelay(failures++));
    };
    wanted.forEach((path, index) => {
        opened.addEventListener(feedEvent(index), (event) => {
            for (const source of followersOf(path)) source.onmessage?.(event as MessageEvent<string>);
        });
    });
    opened.addEventListener(REFUSED_EVENT, (event) => {
        const path = wanted[Number((event as MessageEvent<string>).data)];
        if (path) for (const source of followersOf(path)) source.onerror?.();
    });
    connection = opened;
}

function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    setTimeout(connect, 0);
}

/** A connection that slept with the app is opened again, so every follower
 *  hears `open` and reads what it missed. */
let resumeWatched = false;

function watchResume(): void {
    if (resumeWatched) return;
    resumeWatched = true;
    onResume(() => {
        if (followers.size === 0) return;
        connection?.close();
        connection = null;
        connect();
    });
}

/** Follow one feed over the shared connection. */
export function openFeed(path: string): FeedSource {
    watchResume();
    const source: FeedSource = {
        onopen: null,
        onmessage: null,
        onerror: null,
        close: () => {
            if (followers.delete(source)) schedule();
        }
    };
    const open = connection?.readyState === 1 && carried.includes(path);
    followers.set(source, path);
    // Joining a feed already open: its `open` has been and gone.
    if (open) setTimeout(() => followers.has(source) && source.onopen?.(), 0);
    else schedule();
    return source;
}
