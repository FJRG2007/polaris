"use client";

import { useSyncExternalStore } from "react";

const PHONE = "(max-width: 639px)";

function subscribe(changed: () => void): () => void {
    const query = window.matchMedia?.(PHONE);
    query?.addEventListener("change", changed);
    return () => query?.removeEventListener("change", changed);
}

/** Whether the screen is phone-width, following rotation and resizing. */
export function usePhone(): boolean {
    return useSyncExternalStore(
        subscribe,
        () => window.matchMedia?.(PHONE).matches === true,
        () => false
    );
}
