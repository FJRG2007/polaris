"use client";

/**
 * The picker's order and "Recent" group for whoever is signed in, shared by
 * every picker on the page. The last answer is drawn at once from this
 * browser's copy and read again in the background (at most every 30 s); a
 * new order shows at once and is put back if the server refuses it.
 */

import { toggleFavorite, type PickerPrefs } from "@/lib/polar/picker-order";
import { useCallback, useEffect, useSyncExternalStore } from "react";

const STORAGE_KEY = "polar.picker.prefs";
const ROUTE = "/api/polar/picker";
const FRESH_MS = 30_000;
const EMPTY: PickerPrefs = { order: [], recent: [], favorites: [] };

let state: PickerPrefs | null = null;
/** What the server last refused to save. */
let error: "order" | "star" | null = null;
let readAt = 0;
let reading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit(): void {
    for (const listener of listeners) listener();
}

/** An answer of the right shape, or null. */
function readable(raw: unknown): PickerPrefs | null {
    const value = raw as Partial<PickerPrefs> | null;
    return value && Array.isArray(value.order) && Array.isArray(value.recent)
        ? {
              order: value.order,
              recent: value.recent,
              // A copy kept by an earlier version has none.
              favorites: Array.isArray(value.favorites) ? value.favorites : []
          }
        : null;
}

function cached(): PickerPrefs {
    if (state) return state;
    try {
        const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(STORAGE_KEY);
        const parsed = raw ? readable(JSON.parse(raw)) : null;
        if (parsed) state = parsed;
    } catch {
        // No storage: the server's answer fills it in.
    }
    return state ?? EMPTY;
}

function store(next: PickerPrefs): void {
    state = next;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
        // Kept in memory only.
    }
    emit();
}

function refresh(): void {
    if (reading || Date.now() - readAt < FRESH_MS) return;
    reading = fetch(ROUTE, { cache: "no-store" })
        .then(async (response) => {
            if (!response.ok) return;
            const answer = readable(await response.json().catch(() => null));
            if (!answer) return;
            readAt = Date.now();
            const now = cached();
            if (JSON.stringify(now) !== JSON.stringify(answer)) store(answer);
        })
        .catch(() => undefined)
        .finally(() => {
            reading = null;
        });
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Draws `next` at once and saves it, putting back only what it changed when
 *  the server refuses. */
function save(next: Partial<Pick<PickerPrefs, "order" | "favorites">>): void {
    const before = cached();
    error = null;
    store({ ...before, ...next });
    void fetch(ROUTE, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(next)
    })
        .then((response) => {
            if (!response.ok) throw new Error(`${ROUTE} answered ${response.status}`);
        })
        .catch(() => {
            // Put back what the server still holds.
            error = next.favorites ? "star" : "order";
            store({
                ...cached(),
                ...(next.order ? { order: before.order } : {}),
                ...(next.favorites ? { favorites: before.favorites } : {})
            });
        });
}

export function usePickerPrefs(): {
    prefs: PickerPrefs;
    failed: "order" | "star" | null;
    setOrder: (order: readonly string[]) => void;
    /** Stars a model, or takes its star off (`favoriteKey`). */
    toggleStar: (key: string) => void;
} {
    const prefs = useSyncExternalStore(subscribe, cached, () => EMPTY);
    const failed = useSyncExternalStore(
        subscribe,
        () => error,
        () => null
    );
    useEffect(refresh, []);
    const setOrder = useCallback((order: readonly string[]) => save({ order: [...order] }), []);
    const toggleStar = useCallback(
        (key: string) => save({ favorites: toggleFavorite(cached().favorites, key) }),
        []
    );
    return { prefs, failed, setOrder, toggleStar };
}

/** For tests: forget everything kept between renders. */
export function resetPickerPrefs(): void {
    state = null;
    error = null;
    readAt = 0;
    reading = null;
}
