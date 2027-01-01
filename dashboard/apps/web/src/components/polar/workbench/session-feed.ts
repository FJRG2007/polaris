"use client";

/**
 * A Code session read once however many tabs and panels show it: its thread's
 * tab, its changes, its files. Kept fresh the way the thread itself is - told
 * when something changed, polled underneath - and only while something drawn
 * is asking.
 */

import { keptFetch } from "@/lib/polar/phone/kept";
import { readPoll } from "@/lib/poll-fetch";
import type { PolarCodeThread } from "@/lib/polar/code";
import { useCallback, useSyncExternalStore } from "react";
import { watchSession } from "@/components/polar/session-watch";
import { useSessionScope } from "@/components/session-scope";

/** The fallback under the live watch. */
const POLL_MS = 10_000;

export interface SessionFeed {
    /** Undefined until read; null when it is not there for this account. */
    readonly thread: PolarCodeThread | null | undefined;
    readonly failed: boolean;
}

interface Entry {
    value: SessionFeed;
    readonly listeners: Set<() => void>;
    stop: (() => void) | null;
}

const NOTHING: SessionFeed = { thread: undefined, failed: false };
const entries = new Map<string, Entry>();
/** Sessions nobody is showing, kept so coming back draws at once. */
const KEPT = 20;

function entryOf(sessionId: string): Entry {
    const known = entries.get(sessionId);
    if (known) return known;
    for (const [id, entry] of entries) {
        if (entries.size < KEPT) break;
        if (entry.listeners.size === 0) entries.delete(id);
    }
    const entry: Entry = { value: NOTHING, listeners: new Set(), stop: null };
    entries.set(sessionId, entry);
    return entry;
}

function follow(sessionId: string, entry: Entry, scope: Parameters<typeof watchSession>[1]): void {
    const controller = new AbortController();
    const tell = (value: SessionFeed) => {
        entry.value = value;
        entry.listeners.forEach((listener) => listener());
    };
    const read = () => {
        readPoll<PolarCodeThread | null>("/api/polar/code/thread", { sessionId }, controller.signal, keptFetch)
            .then((thread) => tell({ thread, failed: false }))
            .catch(() => {
                if (!controller.signal.aborted) tell({ ...entry.value, failed: true });
            });
    };
    read();
    const unwatch = watchSession(sessionId, scope, read);
    const timer = setInterval(() => {
        if (document.visibilityState === "visible") read();
    }, POLL_MS);
    entry.stop = () => {
        controller.abort();
        unwatch();
        clearInterval(timer);
        entry.stop = null;
    };
}

/** `sessionId` null, or `active` false, reads nothing and shows what is known. */
export function useSessionFeed(sessionId: string | null, active: boolean): SessionFeed {
    const scope = useSessionScope();
    const subscribe = useCallback(
        (listener: () => void) => {
            if (!sessionId || !active) return () => undefined;
            const entry = entryOf(sessionId);
            entry.listeners.add(listener);
            if (!entry.stop) follow(sessionId, entry, scope);
            return () => {
                entry.listeners.delete(listener);
                if (entry.listeners.size === 0) entry.stop?.();
            };
        },
        [sessionId, active, scope]
    );
    const read = () => (sessionId ? (entries.get(sessionId)?.value ?? NOTHING) : NOTHING);
    return useSyncExternalStore(subscribe, read, () => NOTHING);
}
