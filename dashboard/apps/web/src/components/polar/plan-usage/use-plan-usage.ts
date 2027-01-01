"use client";

/**
 * The person's plan usage, shared by every meter on screen: one read, the last
 * answer shown at once, and a new one asked for while somebody is looking.
 * The server decides when a provider is actually asked.
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { readPoll } from "@/lib/poll-fetch";
import type { loadPlanUsageAction } from "@/app/(app)/polar/settings/usage/plan-actions";
import type { PlanAccountUsage, PlanShows } from "@/lib/polar/plan-usage/shape";

export interface PlanUsageState {
    /** Null until the first answer. */
    readonly accounts: readonly PlanAccountUsage[] | null;
    readonly failed: boolean;
    readonly refreshing: boolean;
}

const AGAIN_MS = 60_000;
const FAILED_MS = 10_000;
const EMPTY: PlanUsageState = { accounts: null, failed: false, refreshing: false };

let state = EMPTY;
let askedAt = 0;
let asking = false;
const listeners = new Set<() => void>();

function set(next: Partial<PlanUsageState>): void {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
}

async function ask(refresh: boolean): Promise<void> {
    if (asking) return;
    asking = true;
    askedAt = Date.now();
    set({ refreshing: true });
    try {
        const result = await readPoll<Awaited<ReturnType<typeof loadPlanUsageAction>>>(
            "/api/polar/plan-usage",
            { refresh: refresh ? "1" : "0" }
        );
        if (result.accounts) set({ accounts: result.accounts, failed: false });
        else set({ failed: true });
    } catch {
        set({ failed: true });
        // A read the network dropped is tried again while somebody is looking.
        setTimeout(() => {
            if (state.failed && listeners.size > 0 && document.visibilityState === "visible")
                void ask(false);
        }, FAILED_MS);
    } finally {
        asking = false;
        set({ refreshing: false });
    }
}

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

export function usePlanUsage(): PlanUsageState & { refresh: () => void; reload: () => void } {
    const value = useSyncExternalStore(
        subscribe,
        () => state,
        () => EMPTY
    );
    useEffect(() => {
        const look = () => {
            if (document.visibilityState === "visible" && Date.now() - askedAt >= AGAIN_MS)
                void ask(false);
        };
        look();
        const timer = setInterval(look, AGAIN_MS);
        return () => clearInterval(timer);
    }, []);
    const refresh = useCallback(() => void ask(true), []);
    const reload = useCallback(() => void ask(false), []);
    return { ...value, refresh, reload };
}

/** Now, moving on while countdowns are on screen. */
export function useNow(everyMs = 30_000): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), everyMs);
        return () => clearInterval(timer);
    }, [everyMs]);
    return now;
}

const SHOWS_KEY = "polaris.polar.usage-shows";
const showsListeners = new Set<() => void>();

function readShows(): PlanShows {
    try {
        return localStorage.getItem(SHOWS_KEY) === "left" ? "left" : "used";
    } catch {
        return "used";
    }
}

/** Whether meters say how much is used (the default) or how much is left. */
export function usePlanShows(): [PlanShows, (next: PlanShows) => void] {
    const shows = useSyncExternalStore(
        (listener) => {
            showsListeners.add(listener);
            return () => showsListeners.delete(listener);
        },
        readShows,
        () => "used" as const
    );
    const setShows = useCallback((next: PlanShows) => {
        try {
            localStorage.setItem(SHOWS_KEY, next);
        } catch {
            // Storage refused: the choice lasts as long as the page.
        }
        for (const listener of showsListeners) listener();
    }, []);
    return [shows, setShows];
}

/** Test seam: forget what was read. */
export function resetPlanUsageStore(): void {
    state = EMPTY;
    askedAt = 0;
    asking = false;
}
