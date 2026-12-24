"use client";

/**
 * A VPN read, stale-while-revalidate: the last answer this tab saw is shown at
 * once while the action is asked again, and replaced only when it changed. Kept
 * in memory for the tab rather than in storage, since a device list names
 * people's machines and addresses.
 */

import { KEPT_READ_PREFIX } from "@/lib/snapshot-cache";
import { useCallback, useEffect, useRef, useState } from "react";

type Answer<T> = { error: string } | ({ error?: undefined } & T);

const last = new Map<string, unknown>();
/** Reads on their way, so screens mounted together ask once. */
const pending = new Map<string, Promise<unknown>>();

/**
 * The answers also kept for the tab's session, so a reloaded page paints the last
 * router state at once: the list, each device's live reading, card and plans,
 * the sites and the adopted access points. No password is
 * in any of them, and they go when the tab closes.
 */
const KEPT =
    /^router:(equipment($|:(reading|wan|networks):)|overview:|sites$|machines$|native-aps$)/;

function keep(key: string, value: unknown): void {
    if (!KEPT.test(key)) return;
    try {
        window.sessionStorage.setItem(KEPT_READ_PREFIX + key, JSON.stringify(value));
    } catch {
        // Full or refused: the next reload waits for the router, nothing else.
    }
}

function kept(key: string): unknown {
    if (!KEPT.test(key)) return undefined;
    try {
        const raw = window.sessionStorage.getItem(KEPT_READ_PREFIX + key);
        return raw === null ? undefined : JSON.parse(raw);
    } catch {
        return undefined;
    }
}

/** How long to wait before asking again after a request got no answer at all. */
const RETRY_MS = [1_000, 2_000, 4_000];

export interface VpnRead<T> {
    /** The newest answer, or null before the first one arrives. */
    readonly data: T | null;
    readonly error: string | null;
    /** Whether the server has answered since this screen opened; until then
     *  `data` may be an older answer this tab kept. */
    readonly confirmed: boolean;
    readonly reload: () => void;
    /** `reload`, skipped while an answer is still on its way, for timers. */
    readonly poll: () => void;
    /** Replace the shown answer, for an optimistic change or its rollback. */
    readonly set: (next: T | ((current: T | null) => T)) => void;
}

/**
 * `failure` is what to show when the action itself could not be reached.
 * `initial` is an answer the server rendered the page with: shown on the first
 * paint, and still asked again like any kept one.
 */
export function useVpnRead<T>(
    key: string,
    load: () => Promise<Answer<T>>,
    failure: string,
    initial?: T
): VpnRead<T> {
    const [data, setData] = useState<T | null>(
        () => initial ?? (last.get(key) as T | undefined) ?? null
    );
    const seeded = useRef(initial);
    const [error, setError] = useState<string | null>(null);
    const [confirmed, setConfirmed] = useState(false);
    const loader = useRef(load);
    loader.current = load;
    const asking = useRef(0);

    const set = useCallback(
        (next: T | ((current: T | null) => T)) => {
            const value =
                typeof next === "function"
                    ? (next as (current: T | null) => T)((last.get(key) as T | undefined) ?? null)
                    : next;
            last.set(key, value);
            keep(key, value);
            setData(value);
        },
        [key]
    );

    const ask = useCallback(
        (shared: boolean) => {
            let live = true;
            let started: Promise<unknown> | null = null;
            asking.current += 1;
            // A request cut on its way (a tunnel this page just brought up moves
            // every route) is asked again before it is called a failure.
            const attempt = (round: number): Promise<Answer<T>> =>
                loader.current().catch((error: unknown) => {
                    if (!live || round >= RETRY_MS.length) throw error;
                    return new Promise<Answer<T>>((resolve, reject) => {
                        setTimeout(
                            () => (live ? resolve(attempt(round + 1)) : reject(error)),
                            RETRY_MS[round]
                        );
                    });
                });
            let asked = shared ? (pending.get(key) as Promise<Answer<T>> | undefined) : undefined;
            if (!asked) {
                asked = attempt(0);
                const own = asked;
                started = own;
                pending.set(key, own);
                void own
                    .catch(() => undefined)
                    .finally(() => {
                        if (pending.get(key) === own) pending.delete(key);
                    });
            }
            asked
                .then((answer) => {
                    if (!live) return;
                    if (answer.error !== undefined) {
                        setError(answer.error);
                        return;
                    }
                    setError(null);
                    const before = JSON.stringify(last.get(key) ?? null);
                    if (JSON.stringify(answer) !== before) set(answer as T);
                    // Another reader of this key may have heard it first: the answer is in
                    // `last` already, but not in what this one shows.
                    else
                        setData((now) =>
                            JSON.stringify(now) === before ? now : (last.get(key) as T)
                        );
                    setConfirmed(true);
                })
                .catch((error: unknown) => {
                    // The action never answered (the page outlived an update, or the
                    // connection dropped): the cause is only ever seen here.
                    if (!live) return;
                    console.error(`polaris: the VPN's ${key} read failed:`, error);
                    setError(failure);
                })
                .finally(() => {
                    asking.current -= 1;
                });
            return () => {
                live = false;
                // A screen that left takes its unanswered read with it: the next one asks afresh.
                if (started && pending.get(key) === started) pending.delete(key);
            };
        },
        [key, set, failure]
    );

    // A change was just made: only a read that starts now can have seen it.
    const reload = useCallback(() => ask(false), [ask]);

    const poll = useCallback(() => {
        if (asking.current === 0) ask(true);
    }, [ask]);

    useEffect(() => {
        if (seeded.current !== undefined) {
            last.set(key, seeded.current);
            keep(key, seeded.current);
            seeded.current = undefined;
        }
        const before = last.has(key) ? undefined : kept(key);
        if (before !== undefined) {
            last.set(key, before);
            setData(before as T);
        }
        return ask(true);
    }, [ask, key]);

    return { data, error, confirmed, reload, poll, set };
}
