"use client";

/**
 * A list read one page at a time, as the reader scrolls.
 *
 * Every Telemetry list (projects, issues, events, an issue's log) is a cursor
 * walk over the database rather than a whole table sent at once: the first page
 * paints, the next is asked for when the last rows come into view, and a change
 * of filter starts over without waiting on a page still in flight.
 */

import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";

export interface CursorPage<T> {
    readonly items: readonly T[];
    readonly next: string | null;
}

export interface CursorList<T> {
    /** Null until the first page arrives, which is what a skeleton waits on. */
    readonly items: readonly T[] | null;
    readonly setItems: (change: SetStateAction<readonly T[]>) => void;
    readonly more: boolean;
    readonly paging: boolean;
    readonly error: string;
    readonly loadMore: () => void;
    readonly reload: () => void;
}

/**
 * The first page of each list somebody opened, by the list's name and key, so
 * going back to a section draws what it last showed at once and reads it again
 * behind it (stale while revalidate) instead of a skeleton every time. Memory
 * only: a reload, a sign-out and an account switch all start a new document.
 */
const keptPages = new Map<string, CursorPage<unknown>>();
const KEPT_PAGES = 100;

function keepPage(at: string, page: CursorPage<unknown>): void {
    keptPages.delete(at);
    keptPages.set(at, page);
    if (keptPages.size > KEPT_PAGES) keptPages.delete(keptPages.keys().next().value as string);
}

/** Forget every kept page. For tests. */
export function forgetKeptPages(): void {
    keptPages.clear();
}

export function useCursorList<T, P extends CursorPage<T> = CursorPage<T>>(
    read: (
        cursor: string | null,
        signal: AbortSignal
    ) => Promise<{ data?: P; error?: string } | undefined>,
    /** Starts the walk over when it changes: the filter, the sort, the project. */
    key: string,
    onPage?: (page: P) => void,
    /** Names the list for the kept first page (see `keptPages`). Without it
     *  every visit starts from a skeleton, as before. */
    cache?: string
): CursorList<T> {
    const keptAt = cache ? `${cache}|${key}` : null;
    const kept = () => (keptAt ? (keptPages.get(keptAt) as P | undefined) : undefined);
    const [items, setRows] = useState<readonly T[] | null>(() => kept()?.items ?? null);
    const [next, setNext] = useState<string | null>(() => kept()?.next ?? null);
    const shownKey = useRef<string | null>(null);
    const [paging, setPaging] = useState(false);
    const [error, setError] = useState("");
    const [round, setRound] = useState(0);
    const generation = useRef(0);
    const pending = useRef<AbortController | null>(null);
    const reader = useRef(read);
    reader.current = read;
    const seen = useRef(onPage);
    seen.current = onPage;

    const keptAtRef = useRef(keptAt);
    keptAtRef.current = keptAt;

    const fetchPage = useCallback(async (cursor: string | null) => {
        const mine = generation.current;
        const at = keptAtRef.current;
        pending.current?.abort();
        const controller = new AbortController();
        pending.current = controller;
        setPaging(true);
        try {
            const result = await reader.current(cursor, controller.signal);
            if (mine !== generation.current || controller.signal.aborted) return;
            if (!result || result.error || !result.data) {
                setError(result?.error ?? "");
                if (cursor === null) setRows((rows) => rows ?? []);
                return;
            }
            const page = result.data;
            setError("");
            seen.current?.(page);
            if (cursor === null && at) keepPage(at, page);
            setRows((rows) => (cursor === null || !rows ? [...page.items] : [...rows, ...page.items]));
            setNext(page.next);
        } catch (caught) {
            if (controller.signal.aborted) return;
            setError(caught instanceof Error ? caught.message : "");
            if (cursor === null) setRows((rows) => rows ?? []);
        } finally {
            if (mine === generation.current) setPaging(false);
        }
    }, []);

    useEffect(() => {
        generation.current += 1;
        // A new list starts from what it last showed, or from nothing. A reload
        // of a kept list keeps its rows until the fresh page replaces them.
        if (shownKey.current !== key || !keptAtRef.current) {
            const first = keptAtRef.current ? (keptPages.get(keptAtRef.current) as P | undefined) : undefined;
            if (shownKey.current !== null || !first) {
                setRows(first ? [...first.items] : null);
                setNext(first?.next ?? null);
            }
            if (first) seen.current?.(first);
            shownKey.current = key;
        }
        void fetchPage(null);
        return () => pending.current?.abort();
    }, [key, round, fetchPage]);

    const loadMore = useCallback(() => {
        if (next && !paging) void fetchPage(next);
    }, [next, paging, fetchPage]);

    const setItems = useCallback(
        (change: SetStateAction<readonly T[]>) =>
            setRows((rows) =>
                typeof change === "function" ? change(rows ?? []) : change
            ),
        []
    );

    return {
        items,
        setItems,
        more: next !== null,
        paging,
        error,
        loadMore,
        reload: () => setRound((value) => value + 1)
    };
}
