/**
 * A venue saved in Settings, said to everything on this browser that names it:
 * the venue picker in the app bar of this tab and of every other tab
 * (BUG-0331: renaming a venue left the bar on the old name until a reload).
 *
 * In this tab by a window event, in the others by a BroadcastChannel. Neither
 * is a source of truth: a listener only replaces a name it already shows.
 */

/** What a save says about a venue. */
export interface VenueSaved {
    readonly id: string;
    readonly name: string;
}

const EVENT = "hospitality:venue-saved";
const CHANNEL = "hospitality-venues";

function channel(): BroadcastChannel | null {
    return typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
}

/** Tells this tab and the browser's other tabs that `venue` was saved. */
export function announceVenueSaved(venue: VenueSaved): void {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent<VenueSaved>(EVENT, { detail: venue }));
    const other = channel();
    other?.postMessage(venue);
    other?.close();
}

function readSaved(raw: unknown): VenueSaved | null {
    if (!raw || typeof raw !== "object") return null;
    const { id, name } = raw as Record<string, unknown>;
    return typeof id === "string" && typeof name === "string" && name.trim() !== "" ? { id, name } : null;
}

/** Calls `listener` for every venue saved on this browser; returns the unsubscribe. */
export function onVenueSaved(listener: (venue: VenueSaved) => void): () => void {
    if (typeof window === "undefined") return () => {};
    const local = (event: Event) => {
        const venue = readSaved((event as CustomEvent<unknown>).detail);
        if (venue) listener(venue);
    };
    window.addEventListener(EVENT, local);
    const other = channel();
    if (other) {
        other.onmessage = (event: MessageEvent) => {
            const venue = readSaved(event.data);
            if (venue) listener(venue);
        };
    }
    return () => {
        window.removeEventListener(EVENT, local);
        other?.close();
    };
}
