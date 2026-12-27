"use client";

/**
 * The same optimistic removal, for a delete pressed in one component and listed in
 * another: a panel, or a screen of its own, that closes while lists elsewhere leave
 * the thing out. A refusal takes the mark off, so it shows again where it was.
 */

import { useSyncExternalStore } from "react";
import { refusalOf } from "./use-optimistic-toggle";

export interface Departures {
    /** Delete `key` through `send`. Null once it is gone, else why it was kept (the
     *  server's words, or an empty string when it gave none). */
    readonly leave: (key: string, send: () => Promise<unknown>) => Promise<string | null>;
    /** The keys to leave out of a list. */
    readonly useLeaving: () => ReadonlySet<string>;
}

export function createDepartures(): Departures {
    let leaving: ReadonlySet<string> = new Set();
    const watchers = new Set<() => void>();
    const mark = (next: ReadonlySet<string>) => {
        leaving = next;
        for (const watcher of watchers) watcher();
    };
    const watch = (watcher: () => void) => {
        watchers.add(watcher);
        return () => void watchers.delete(watcher);
    };
    const read = () => leaving;
    return {
        async leave(key, send) {
            mark(new Set([...leaving, key]));
            const result = await Promise.resolve()
                .then(send)
                .catch(() => ({ error: true }));
            const refused = refusalOf(result);
            // A deleted key stays marked: a list may still hold the page it was on.
            if (!refused) return null;
            mark(new Set([...leaving].filter((one) => one !== key)));
            return refused.message ?? "";
        },
        useLeaving: () => useSyncExternalStore(watch, read, read)
    };
}
