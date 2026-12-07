"use client";

/**
 * A page with a sidebar of its own (Polar's chat list) puts the button that
 * opens it where every app keeps its menu button on a phone: in the top bar,
 * not in a row of its own under it. The page registers what opening means
 * while its own button would show; `AppNavDrawer` draws the header button for
 * it. One page owns it at a time - the last one registered, until it leaves.
 */

import { useEffect, useSyncExternalStore } from "react";

let opener: (() => void) | null = null;
const listeners = new Set<() => void>();

function emit() {
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Registers `open` as the top bar's menu button while it is not null. Pass a stable function. */
export function usePageNavDrawer(open: (() => void) | null) {
    useEffect(() => {
        if (!open) return;
        opener = open;
        emit();
        return () => {
            if (opener !== open) return;
            opener = null;
            emit();
        };
    }, [open]);
}

/** What the top bar's menu button opens for the page on screen, or null for the app's own rail. */
export function usePageNavOpener(): (() => void) | null {
    return useSyncExternalStore(subscribe, () => opener, () => null);
}
