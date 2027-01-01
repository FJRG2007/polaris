"use client";

/** An on/off preference of this browser, shared by every component reading it. */

import { useSyncExternalStore } from "react";
import { readStored, writeStored } from "@/lib/polar/stored";

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    window.addEventListener("storage", listener);
    return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", listener);
    };
}

export function useStoredSwitch(key: string): readonly [boolean, (on: boolean) => void] {
    const on = useSyncExternalStore(
        subscribe,
        () => readStored(key) === "1",
        () => false
    );
    const set = (next: boolean) => {
        writeStored(key, next ? "1" : "0");
        for (const listener of listeners) listener();
    };
    return [on, set];
}
