"use client";

/**
 * One region of the Activity screen, read the way the rest of Polaris reads a
 * screen: the last answer is drawn the instant the region mounts, the read goes
 * out behind it, and the answer is swapped in only when it arrives.
 *
 * The cache lives for the tab, not in storage: these are readings of somebody's
 * database, and a stale chart from yesterday is worse than a skeleton for a
 * second. Bounded, so a tab that opened a hundred databases does not hold a
 * hundred reports.
 */

import { pollWhileVisible } from "@polaris/ui";
import { useCallback, useEffect, useRef, useState } from "react";

const KEPT = 60;
const cache = new Map<string, unknown>();

function remember(key: string, value: unknown): void {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > KEPT) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
    }
}

export interface Region<T> {
    /** The last answer, from this visit or the one before; null before the first. */
    readonly value: T | null;
    readonly error: string;
    /** A read is in flight. The value, when there is one, stays on screen. */
    readonly loading: boolean;
    readonly refresh: () => void;
}

export function useRegion<T>(
    key: string,
    load: () => Promise<{ value?: T; error?: string }>,
    pollMs: number | null
): Region<T> {
    const [value, setValue] = useState<T | null>((cache.get(key) as T | undefined) ?? null);
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);
    // The latest ask wins: an answer for a range the reader has since left must
    // not overwrite the one they are looking at.
    const latest = useRef(0);
    const loader = useRef(load);
    loader.current = load;

    const refresh = useCallback(() => {
        const ask = ++latest.current;
        setLoading(true);
        void loader
            .current()
            .then((result) => {
                if (ask !== latest.current) return;
                if (result.error) {
                    setError(result.error);
                    return;
                }
                if (result.value === undefined) return;
                setError("");
                remember(key, result.value);
                setValue(result.value);
            })
            .catch(() => {
                if (ask === latest.current) setError("");
            })
            .finally(() => {
                if (ask === latest.current) setLoading(false);
            });
    }, [key]);

    useEffect(() => {
        setValue((cache.get(key) as T | undefined) ?? null);
        setError("");
        refresh();
        if (pollMs === null) return () => void latest.current++;
        const stop = pollWhileVisible(refresh, pollMs);
        return () => {
            stop();
            latest.current++;
        };
    }, [key, pollMs, refresh]);

    return { value, error, loading, refresh };
}
