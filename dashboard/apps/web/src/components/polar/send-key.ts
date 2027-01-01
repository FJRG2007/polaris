"use client";

/**
 * Which keys send from Polar's composers: Enter, or Ctrl/Cmd+Enter with Enter
 * left as a new line. Kept in this browser, as it is about this keyboard.
 */

import { useSyncExternalStore } from "react";
import { readStored, writeStored } from "@/lib/polar/stored";

const KEY = "polar.sendWithModEnter";
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    window.addEventListener("storage", listener);
    return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", listener);
    };
}

export function useSendWithModEnter(): boolean {
    return useSyncExternalStore(
        subscribe,
        () => readStored(KEY) === "1",
        () => false
    );
}

export function setSendWithModEnter(on: boolean): void {
    writeStored(KEY, on ? "1" : "0");
    for (const listener of listeners) listener();
}
