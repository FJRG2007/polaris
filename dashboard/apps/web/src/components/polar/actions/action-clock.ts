"use client";

/**
 * The time the action rows count with. One ticker for the whole page - a
 * thread with forty running rows still sets one interval, and none at all
 * while nothing runs - and a memory of when a chat's call was first seen
 * running, since a chat's tool parts carry no start time of their own.
 */

import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    if (timer === null) {
        now = Date.now();
        timer = setInterval(() => {
            now = Date.now();
            for (const one of listeners) one();
        }, 1000);
    }
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer !== null) {
            clearInterval(timer);
            timer = null;
        }
    };
}

const idle = () => () => undefined;
const read = () => now;

/** The time, ticking once a second while `on`; standing still otherwise. */
export function useActionNow(on: boolean): number {
    return useSyncExternalStore(on ? subscribe : idle, read, read);
}

/** How many tickers are running: for the test that there is only ever one. */
export function tickerListeners(): number {
    return listeners.size;
}

/** The most calls whose times are remembered; the oldest go first. */
const SEEN_MOST = 5_000;
const seen = new Map<string, { start: number; end: number | null }>();

/**
 * When a call was first seen running and when it was first seen ended, for a
 * call that does not say (a chat's tool part). A call only ever seen ended
 * (an answer read from history) has no times: nothing here watched it run.
 */
export function seenTimes(id: string, live: boolean, at = Date.now()): { startedAt: number | null; ms: number | null } {
    let entry = seen.get(id);
    if (!entry) {
        if (!live) return { startedAt: null, ms: null };
        entry = { start: at, end: null };
        seen.set(id, entry);
        if (seen.size > SEEN_MOST) seen.delete(seen.keys().next().value!);
    } else if (!live && entry.end === null) {
        entry.end = at;
    }
    return { startedAt: entry.start, ms: entry.end === null ? null : entry.end - entry.start };
}
