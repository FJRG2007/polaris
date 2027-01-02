/** Which port, and where on it, a session's preview was asked to show. */

import { useSyncExternalStore } from "react";

export interface AskedPort {
    readonly sessionId: string;
    readonly port: number;
    readonly path: string;
    /** Tells one ask from the next. */
    readonly turn: number;
}

let asked: AskedPort | null = null;
const listeners = new Set<() => void>();

export function askPreviewPort(sessionId: string, port: number, path: string): void {
    asked = { sessionId, port, path, turn: (asked?.turn ?? 0) + 1 };
    listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export function useAskedPort(sessionId: string): AskedPort | null {
    return useSyncExternalStore(
        subscribe,
        () => (asked?.sessionId === sessionId ? asked : null),
        () => null
    );
}
