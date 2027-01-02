/**
 * One live connection per device instead of one per tab.
 *
 * Every tab that opened a server-sent stream held its own: five tabs on the same
 * account meant five connections the server had to keep polling for, and every
 * side effect that belongs to the device rather than to a tab - the notification
 * chime above all - happened five times at once. Browsers also cap concurrent
 * connections per origin, so enough tabs and one of them simply never connects.
 *
 * So the tabs elect one of themselves. The election is a Web Lock: whoever is
 * granted it holds the connection for as long as it lives, and the browser
 * releases the lock by itself when that tab is closed or crashes, which hands it
 * to whichever tab was waiting. The holder relays every frame over a
 * BroadcastChannel, so the others stay live without a connection of their own,
 * and each frame says whether the tab reading it is the one that took it off the
 * wire - that is what makes a per-device effect happen once.
 *
 * Two ways out, because a shared connection must never be worse than a private
 * one. A browser without Web Locks or BroadcastChannel (or serving this over
 * plain http, where locks are unavailable) gives every tab its own connection,
 * exactly as before. And a holder that goes quiet - which is what a browser
 * freezing a long-hidden background tab looks like from here - is abandoned:
 * after `SILENCE_MS` without a frame or a heartbeat, a waiting tab stops
 * trusting it and connects for itself.
 *
 * Tabs only ever share with tabs of the same `scope`. The connection is
 * authorized by the session cookie the moment it opens and keeps serving that
 * account for its whole life, so a tab left open on a previous account must not
 * be able to feed the tab of the current one.
 */

import { z } from "zod";
import { feedOf } from "@/lib/live/feeds";
import { openFeed, streamRetryDelay, type FeedSource } from "@/lib/live/mux";
import { onResume } from "@/lib/live/resume";
import { noteStreamTrouble } from "@/lib/reachability";

/** A frame as it reaches a subscriber. */
export interface SharedFrame {
    /** The `data` field of the server-sent event, still unparsed. */
    data: string;
    /**
     * Whether this tab took the frame off the wire itself rather than being
     * handed it by another tab. An effect that belongs to the device - a sound,
     * a desktop notification - is the owner's to run, so it happens once however
     * many tabs are open.
     */
    owner: boolean;
    /** The frame's `event` name, for a stream followed with named events;
     *  absent for an unnamed one. */
    event?: string;
}

export interface PeerChannel<T> {
    post: (message: T) => void;
    close: () => void;
}

/** Namespaces the lock and the channel, which are per-origin and shared with
 *  anything else the app might name the same way. */
const PREFIX = "polaris.live:";

/** How often the holder says it is still there. Frames are too rare to prove it:
 *  a quiet feed is normal, a frozen tab is not. */
const BEAT_MS = 10000;

/** How long a waiting tab tolerates silence before it serves itself. Several
 *  heartbeats, so a slow tab is not mistaken for a dead one. */
const SILENCE_MS = 35000;

const relaySchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("frame"), data: z.string(), event: z.string().min(1).max(64).optional() }),
    z.object({ kind: z.literal("beat") }),
    // The holder's connection dropped and came back: frames were lost between.
    z.object({ kind: z.literal("reopen") })
]);

type Relay = z.infer<typeof relaySchema>;

/**
 * One connection per stream in THIS tab, whatever asks for it.
 *
 * The tabs elect one of themselves below, and that election is a Web Lock - which
 * does not exist outside a secure context, so on a Polaris reached over plain http
 * at a LAN address there is none. Every subscription then served itself, and a tab
 * has more than one: the bell follows this stream and so does the administration
 * waiting count. Two connections in one tab, two feed polls, and - since the
 * server elects exactly one of an account's connections to carry the chime - a
 * coin flip over which of them got it. The one that never reads it won about half
 * the time, and that device then went quiet for the rest of the page's life.
 *
 * So sharing happens twice, at two scales: this map inside the tab, the lock
 * between tabs. Keyed on the same name the lock uses, so they agree about what
 * "the same stream" means.
 */
interface SharedConnection {
    readonly listeners: Set<(frame: SharedFrame) => void>;
    readonly reopenListeners: Set<() => void>;
    readonly openListeners: Set<() => void>;
    readonly stop: () => void;
}

const inThisTab = new Map<string, SharedConnection>();

/**
 * Follow a server-sent stream, sharing one connection with every other tab on
 * this device that asked for the same path and scope - and with everything in this
 * tab that asked for it. Returns the unsubscribe.
 */
export function subscribeSharedStream(
    path: string,
    scope: string,
    onFrame: (frame: SharedFrame) => void,
    /** The stream came back after a gap - a dropped connection reopened, or a
     *  silent holder replaced - so whatever was sent meanwhile never arrived.
     *  What a subscriber that keeps state off the frames reads everything
     *  again on. */
    onReopen?: () => void,
    /** The named events (`event: change`) the stream sends, which reach
     *  `onFrame` with their name; unnamed frames always do. Part of what the
     *  stream is: every subscriber of one path passes the same names. */
    events: readonly string[] = [],
    /** This tab's own connection opened - the first time as well as after a
     *  gap - or another tab said its connection reopened. The server sends
     *  nothing from before the opening, so whatever happened between a page
     *  reading its state and the stream reaching it is only on the server:
     *  what a subscriber that read its state before then reads again on. */
    onOpen?: () => void
): () => void {
    const name = `${PREFIX}${scope}:${path}`;
    let shared = inThisTab.get(name);
    if (!shared) {
        const listeners = new Set<(frame: SharedFrame) => void>();
        const reopenListeners = new Set<() => void>();
        const openListeners = new Set<() => void>();
        // A copy, so a listener that unsubscribes while being handed a frame does
        // not change the set being walked.
        const stop = followStream(
            path,
            name,
            events,
            (frame) => {
                for (const listener of [...listeners]) listener(frame);
            },
            () => {
                for (const listener of [...reopenListeners]) listener();
            },
            () => {
                for (const listener of [...openListeners]) listener();
            }
        );
        shared = { listeners, reopenListeners, openListeners, stop };
        inThisTab.set(name, shared);
    }
    const held = shared;
    held.listeners.add(onFrame);
    if (onReopen) held.reopenListeners.add(onReopen);
    if (onOpen) held.openListeners.add(onOpen);

    let done = false;
    return () => {
        // Idempotent: a second call must not close a connection somebody else
        // opened under the same name in between.
        if (done) return;
        done = true;
        held.listeners.delete(onFrame);
        if (onReopen) held.reopenListeners.delete(onReopen);
        if (onOpen) held.openListeners.delete(onOpen);
        if (held.listeners.size > 0) return;
        if (inThisTab.get(name) === held) inThisTab.delete(name);
        held.stop();
    };
}

/** The connection itself: the election between tabs, the relay, and the fallbacks.
 *  One of these exists per shared stream per tab. */
function followStream(
    path: string,
    name: string,
    events: readonly string[],
    onFrame: (frame: SharedFrame) => void,
    onReopen: () => void,
    onOpen: () => void
): () => void {
    const channel = openChannel(name);
    const locks = lockManager();
    const abort = new AbortController();

    let stopped = false;
    let source: EventSource | FeedSource | null = null;
    let holder = false;
    let beat: ReturnType<typeof setInterval> | null = null;
    let watchdog: ReturnType<typeof setTimeout> | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let release: (() => void) | null = null;
    /** Whether this tab has been on the stream at all yet - its own connection
     *  opened, or a frame or heartbeat relayed. An opening after that is a
     *  reopening: there was a stretch with nobody listening. */
    let followed = false;

    /** Open a connection of this tab's own. Idempotent: the holder calls it on
     *  election and a tab that gave up waiting calls it on its own. */
    function connect(): void {
        if (stopped || source) return;
        clearWatchdog();
        // The feeds every screen follows share one connection (`lib/live/feeds`).
        const opened = events.length === 0 && feedOf(path) ? openFeed(path) : new EventSource(path);
        opened.onopen = () => {
            if (stopped) return;
            failures = 0;
            if (followed) {
                if (holder) channel?.postMessage({ kind: "reopen" } satisfies Relay);
                onReopen();
            }
            followed = true;
            onOpen();
        };
        const take = (data: string, event?: string) => {
            if (stopped) return;
            if (holder) channel?.postMessage({ kind: "frame", data, event } satisfies Relay);
            onFrame(event ? { data, owner: true, event } : { data, owner: true });
        };
        opened.onmessage = (event: MessageEvent<string>) => take(event.data);
        for (const named of events)
            (opened as EventSource).addEventListener(named, (event) => take((event as MessageEvent<string>).data, named));
        // A dropped connection is the first sign that Polaris stopped answering.
        // EventSource reconnects by itself; this only asks whether it can.
        opened.onerror = () => {
            if (stopped) return;
            noteStreamTrouble();
            // A connection of its own closed for good is opened again; a feed's is `mux`'s to replace.
            if ((opened as { readyState?: number }).readyState !== 2 || source !== opened) return;
            source = null;
            retry = setTimeout(connect, streamRetryDelay(failures++));
        };
        source = opened;
    }

    function clearWatchdog(): void {
        if (!watchdog) return;
        clearTimeout(watchdog);
        watchdog = null;
    }

    /** Restart the countdown on the tab holding the connection. */
    function armWatchdog(): void {
        if (stopped || holder || source) return;
        clearWatchdog();
        watchdog = setTimeout(() => {
            watchdog = null;
            connect();
        }, SILENCE_MS);
    }

    // A connection of its own that slept with the page is opened again, so its
    // `open` says a gap happened. One over the shared feed is the mux's to reopen.
    const stopResume = onResume(() => {
        if (stopped || !source || !(source instanceof EventSource)) return;
        source.close();
        source = null;
        connect();
    });

    if (channel) {
        channel.onmessage = (event: MessageEvent<unknown>) => {
            // A tab that ended up serving itself has the frames first-hand and
            // would otherwise apply each of them twice.
            if (stopped || holder || source) return;
            const relay = relaySchema.safeParse(event.data);
            if (!relay.success) return;
            armWatchdog();
            if (relay.data.kind === "reopen") {
                onReopen();
                onOpen();
                return;
            }
            followed = true;
            if (relay.data.kind === "frame") {
                const { data, event } = relay.data;
                onFrame(event ? { data, owner: false, event } : { data, owner: false });
            }
        };
    }

    if (!channel || !locks) {
        // Nothing to share through. Every tab keeps its own connection, which is
        // what this replaced and is still correct, only heavier.
        connect();
    } else {
        armWatchdog();
        void locks
            .request(name, { signal: abort.signal }, () =>
                new Promise<void>((resolve) => {
                    // The lock is held until this promise settles, so it is kept
                    // for the life of the subscription and released on teardown.
                    if (stopped) return resolve();
                    holder = true;
                    connect();
                    beat = setInterval(() => channel.postMessage({ kind: "beat" } satisfies Relay), BEAT_MS);
                    release = resolve;
                })
            )
            .catch(() => {
                // Aborted on teardown, or the browser refused the lock outright.
                // A tab with no connection and nobody to listen to is the one
                // state worth avoiding, so fall back to serving itself.
                if (!stopped && !holder) connect();
            });
    }

    return () => {
        stopped = true;
        stopResume();
        clearWatchdog();
        if (retry) clearTimeout(retry);
        if (beat) clearInterval(beat);
        beat = null;
        source?.close();
        source = null;
        channel?.close();
        // Aborting a granted lock does nothing; resolving what the holder is
        // waiting on is what releases it and elects the next tab.
        if (holder) release?.();
        else abort.abort();
    };
}

/**
 * A channel between the tabs of one device, for what a tab did rather than what
 * the server said. Messages arrive unvalidated - a tab still running a previous
 * build of the app is on it too - so the receiver is handed them as `unknown`.
 */
export function openPeerChannel<T>(name: string, scope: string, onMessage: (message: unknown) => void): PeerChannel<T> {
    const channel = openChannel(`${PREFIX}${scope}:${name}`);
    if (channel) channel.onmessage = (event: MessageEvent<unknown>) => onMessage(event.data);
    return {
        post: (message: T) => channel?.postMessage(message),
        close: () => channel?.close()
    };
}

function openChannel(name: string): BroadcastChannel | null {
    if (typeof BroadcastChannel === "undefined") return null;
    try {
        return new BroadcastChannel(name);
    } catch {
        return null;
    }
}

/** Absent on plain http and in a browser too old for the API. */
function lockManager(): LockManager | null {
    if (typeof navigator === "undefined") return null;
    return (navigator as Navigator & { locks?: LockManager }).locks ?? null;
}
