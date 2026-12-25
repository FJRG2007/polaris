"use client";

/**
 * A router's devices, a page at a time, as the screen filters them.
 *
 * Stale-while-revalidate: the last answer for the same filters is shown at once
 * (kept for the tab, in memory, since the list names people's machines) while the
 * first page is asked again, and replaces what is shown only when it differs.
 * Every filter and the search run on the server; "show more" follows the cursor.
 * While the page is in view the pages already loaded are read again on a timer.
 */

import { openLockScreen } from "@/lib/router/locked-answer";
import { pollWhileVisible } from "@polaris/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Client } from "@/lib/router/equipment/clients/merge";
import type { ClientList } from "@/lib/router/equipment/clients/service";

export interface ClientFilters {
    readonly q: string;
    readonly network: string;
    readonly online: "all" | "online" | "offline";
    readonly via: "all" | "wired" | "wifi";
    /** Also list what is only seen on the router's internet side. */
    readonly internet: boolean;
}

export const NO_FILTERS: ClientFilters = {
    q: "",
    network: "",
    online: "all",
    via: "all",
    internet: false
};

/** How often the loaded pages are read again while the page is in view. */
const REFRESH_MS = 15_000;
const PAGE = 50;

/** What the screen holds: every page loaded so far, and what the last one said about the rest. */
export interface ClientsState {
    readonly items: readonly Client[];
    readonly next: string | null;
    readonly meta: Omit<ClientList, "items" | "next">;
}

const last = new Map<string, ClientsState>();

function keyOf(routerId: string, filters: ClientFilters): string {
    return JSON.stringify([
        routerId,
        filters.q,
        filters.network,
        filters.online,
        filters.via,
        filters.internet
    ]);
}

async function fetchPage(
    routerId: string,
    filters: ClientFilters,
    cursor: string,
    signal: AbortSignal
): Promise<ClientList> {
    const params = new URLSearchParams({
        q: filters.q,
        network: filters.network,
        online: filters.online,
        via: filters.via,
        internet: String(filters.internet),
        cursor,
        limit: String(PAGE)
    });
    const response = await fetch(`/api/router/equipment/${routerId}/clients?${params}`, {
        signal,
        headers: { accept: "application/json" }
    });
    const body = (await response.json().catch(() => null)) as
        (ClientList & { error?: undefined }) | { error?: string } | null;
    openLockScreen(response.status, body);
    if (!response.ok || !body || "error" in body) throw new Error(body?.error ?? "");
    return body as ClientList;
}

function stateOf(pages: readonly ClientList[]): ClientsState {
    const final = pages.at(-1)!;
    const { items: _items, next, ...meta } = final;
    return { items: pages.flatMap((page) => page.items), next, meta };
}

export function useClientPages(routerId: string | null, filters: ClientFilters) {
    const key = routerId ? keyOf(routerId, filters) : "";
    const [state, setState] = useState<ClientsState | null>(() => last.get(key) ?? null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [more, setMore] = useState(false);
    const shown = useRef(key);
    const loaded = useRef(1);
    const abort = useRef<AbortController | null>(null);

    const keep = useCallback((forKey: string, next: ClientsState) => {
        last.set(forKey, next);
        // An answer for filters the reader has since left is kept, never shown.
        if (shown.current !== forKey) return;
        setState((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    }, []);

    /** Reads the first `count` pages again, from the first cursor. */
    const read = useCallback(
        async (count: number, quiet: boolean) => {
            if (!routerId) return;
            abort.current?.abort();
            const controller = new AbortController();
            abort.current = controller;
            const forKey = keyOf(routerId, filters);
            if (!quiet) setBusy(true);
            try {
                const pages: ClientList[] = [];
                let cursor = "";
                for (let index = 0; index < count; index += 1) {
                    const page = await fetchPage(routerId, filters, cursor, controller.signal);
                    pages.push(page);
                    if (page.next === null) break;
                    cursor = page.next;
                }
                loaded.current = pages.length;
                setError(null);
                keep(forKey, stateOf(pages));
            } catch (failure) {
                if (controller.signal.aborted) return;
                setError(failure instanceof Error ? failure.message : "");
            } finally {
                if (abort.current === controller) setBusy(false);
            }
        },
        [routerId, filters, keep]
    );

    useEffect(() => {
        shown.current = key;
        loaded.current = 1;
        setState(last.get(key) ?? null);
        setError(null);
        if (!routerId) return;
        void read(1, false);
        const stop = pollWhileVisible(() => void read(loaded.current, true), REFRESH_MS);
        return () => {
            stop();
            abort.current?.abort();
        };
    }, [key, routerId, read]);

    const showMore = useCallback(async () => {
        if (!routerId || !state?.next || more) return;
        setMore(true);
        try {
            const page = await fetchPage(
                routerId,
                filters,
                state.next,
                new AbortController().signal
            );
            loaded.current += 1;
            keep(keyOf(routerId, filters), {
                items: [...state.items, ...page.items],
                next: page.next,
                meta: stateOf([page]).meta
            });
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : "");
        } finally {
            setMore(false);
        }
    }, [routerId, filters, state, more, keep]);

    return {
        state,
        error,
        /** The first read of these filters is on its way and nothing is shown yet. */
        loading: state === null && error === null && routerId !== null,
        refreshing: busy && state !== null,
        more,
        showMore,
        reload: () => void read(Math.max(loaded.current, 1), false)
    };
}
