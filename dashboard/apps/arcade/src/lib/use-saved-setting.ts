"use client";

/**
 * One of the reader's account settings in the browser: the last known value at
 * once (so it applies offline and before the server answers), then the account's.
 * A save shows at once and goes back if the server refuses it. The route answers
 * `{ settings }` to GET and takes the value itself as the body of a PUT.
 */

import { useCallback, useEffect, useRef, useState } from "react";

export function useSavedSetting<T>({
    url,
    cacheKey,
    fallback,
    read
}: {
    url: string;
    cacheKey: string;
    fallback: T;
    /** Whatever was stored or answered, as a value that holds. */
    read: (raw: unknown) => T;
}): {
    settings: T;
    /** Resolves false when it could not be saved (and was put back). */
    save: (next: T) => Promise<boolean>;
} {
    const [settings, setSettings] = useState<T>(fallback);
    const current = useRef(settings);
    const saved = useRef(settings);
    const edited = useRef(false);
    const queue = useRef<Promise<unknown>>(Promise.resolve());
    const parse = useRef(read);
    parse.current = read;

    const show = useCallback(
        (next: T) => {
            current.current = next;
            setSettings(next);
            try {
                window.localStorage.setItem(cacheKey, JSON.stringify(next));
            } catch {
                // No storage (private mode): the server's copy still applies
            }
        },
        [cacheKey]
    );

    useEffect(() => {
        let live = true;
        try {
            const stored = window.localStorage.getItem(cacheKey);
            if (stored) {
                saved.current = parse.current(JSON.parse(stored));
                show(saved.current);
            }
        } catch {
            // No storage or an unreadable copy: the server's applies
        }
        const load = async () => {
            const response = await fetch(url, { cache: "no-store" });
            if (!response.ok) return;
            const body = (await response.json()) as { settings?: unknown };
            if (!live || edited.current) return;
            saved.current = parse.current(body.settings);
            show(saved.current);
        };
        // Offline: the cached value stays
        void load().catch(() => undefined);
        return () => {
            live = false;
        };
    }, [url, cacheKey, show]);

    const save = useCallback(
        (next: T) => {
            edited.current = true;
            show(next);
            // One write at a time, so the last change is the one that stays
            const done = queue.current.then(async () => {
                const ok = await fetch(url, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(next)
                })
                    .then((response) => response.ok)
                    .catch(() => false);
                if (ok) saved.current = next;
                else if (current.current === next) show(saved.current);
                return ok;
            });
            queue.current = done;
            return done;
        },
        [url, show]
    );

    return { settings, save };
}
