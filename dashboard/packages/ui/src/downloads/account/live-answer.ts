"use client";

/**
 * The last answer a download card saw, drawn while it asks again.
 *
 * A card on Downloads is a list of places Polaris runs, a button beside each,
 * and a version. Only the version and the file behind each button come from a
 * lookup (GitHub's releases, the Android stores), so only those wait: the card
 * is drawn at once, the version this browser saw last is filled in from
 * `localStorage` before the network is asked anything, and the fresh answer
 * replaces it when it lands - a re-render only when something actually changed.
 *
 * The first frame is always the "not known yet" one, on the server and in the
 * browser alike, so hydration has nothing to disagree about; the held answer is
 * applied in the effect right after, before the lookup can possibly answer.
 */

import { useEffect, useState } from "react";

/** Where the answers are kept, one entry per thing looked up. */
const PREFIX = "polaris.downloads.";

export interface LiveAnswer<T> {
    /** The newest answer known: the fresh one, or until it lands the one this
     *  browser last saw. Null when there is neither. */
    readonly value: T | null;
    /** True until the lookup has answered or failed. */
    readonly pending: boolean;
}

/** How a card reads, keeps and settles one lookup. */
export interface LiveAnswerOptions<T> {
    /** Whether something read back from storage has the expected shape: storage
     *  is shared with every other script on the origin, so it is checked. */
    readonly valid: (value: unknown) => value is T;
    /** Whether a fresh answer is worth keeping for the next visit. An answer that
     *  only says the lookup could not be made is not. Default: every answer. */
    readonly keep?: (fresh: T) => boolean;
    /** The answer to draw, from the one held and the fresh one. Default: fresh. */
    readonly settle?: (held: T | null, fresh: T) => T;
}

function storageKey(key: string): string {
    return `${PREFIX}${key}`;
}

/** The answer this browser last saw for `key`, or null. Never throws: storage
 *  can be disabled, full, or hold anything at all. */
export function readHeld<T>(key: string, valid: (value: unknown) => value is T): T | null {
    try {
        const raw = window.localStorage.getItem(storageKey(key));
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        return valid(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function writeHeld(key: string, value: unknown): void {
    try {
        window.localStorage.setItem(storageKey(key), JSON.stringify(value));
    } catch {
        // Storage off or full: the next visit asks again, which is all it costs.
    }
}

function same(a: unknown, b: unknown): boolean {
    return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The answer to draw for one lookup: the one this browser held, at once, and the
 * fresh one once `answer` settles. A rejected `answer` ends the wait and keeps
 * whatever was held (`value` null when nothing was).
 *
 * `options` is read when `answer` changes, so it should be a module constant.
 */
export function useLiveAnswer<T>(
    key: string,
    answer: Promise<T>,
    options: LiveAnswerOptions<T>
): LiveAnswer<T> {
    const [state, setState] = useState<LiveAnswer<T>>({ value: null, pending: true });

    useEffect(() => {
        let live = true;
        const held = readHeld(key, options.valid);
        if (held !== null) setState({ value: held, pending: true });
        answer.then(
            (fresh) => {
                if (!live) return;
                if (options.keep?.(fresh) ?? true) writeHeld(key, fresh);
                const next = options.settle ? options.settle(held, fresh) : fresh;
                // The same value as the one on screen keeps its object, so nothing
                // under it re-renders for an answer that changed nothing.
                setState((now) => ({ value: same(now.value, next) ? now.value : next, pending: false }));
            },
            () => {
                if (live) setState((now) => ({ value: now.value, pending: false }));
            }
        );
        return () => {
            live = false;
        };
        // `options` is a module constant at every call site.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, answer]);

    return state;
}
