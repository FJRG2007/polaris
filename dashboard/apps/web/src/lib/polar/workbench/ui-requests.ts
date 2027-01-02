/**
 * Something the palette asks of a control that may not be on screen yet: open
 * the pull request form, or the saved commands. The ask is held until the
 * control takes it, once, and not past a moment, so a control that never
 * appears does not open later out of nowhere. An ask can say what with: the
 * address the browser is wanted on.
 */

import { useEffect, useRef } from "react";

const HELD_MS = 10_000;
const asked = new Map<string, { at: number; what: string }>();
const listeners = new Set<() => void>();

export function ask(key: string, what = ""): void {
    asked.set(key, { at: Date.now(), what });
    for (const listener of [...listeners]) listener();
}

/** Takes the ask for `key`, if there is a fresh one. */
export function take(key: string, now = Date.now()): boolean {
    return takeWhat(key, now) !== null;
}

/** The same, for what it was asked with. */
function takeWhat(key: string, now = Date.now()): string | null {
    const held = asked.get(key);
    if (!held) return null;
    asked.delete(key);
    return now - held.at < HELD_MS ? held.what : null;
}

function useListener(look: () => void, key: string, ready: boolean): void {
    const latest = useRef(look);
    latest.current = look;
    useEffect(() => {
        if (!ready) return;
        const run = () => latest.current();
        run();
        listeners.add(run);
        return () => void listeners.delete(run);
    }, [key, ready]);
}

/** Runs `open` when `key` is asked for, now or before this mounted. While not
 *  `ready` the ask waits. */
export function useAsked(key: string, ready: boolean, open: (what: string) => void): void {
    useListener(
        () => {
            const what = takeWhat(key);
            if (what !== null) open(what);
        },
        key,
        ready
    );
}

/** Told of an ask without taking it, to bring the control that will on screen. */
export function usePeek(key: string, tell: () => void): void {
    useListener(
        () => {
            if (asked.has(key)) tell();
        },
        key,
        true
    );
}
