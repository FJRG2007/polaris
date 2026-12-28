"use client";

/**
 * A list row that leaves the moment it is deleted and comes back if the server refuses.
 *
 * The list is never edited: rows are only hidden from it, so a refused delete puts the
 * row back exactly where it was, and a refetch in between cannot reorder or duplicate
 * it. Each row has its own save, so deleting one never holds up the next.
 *
 * For a delete that must not look done before it is (an account, a session, a key,
 * money), pass `keep`: the row stays and `isRemoving(key)` is true until the answer.
 */

import { useTranslations } from "../i18n";
import { useToast } from "../components/toast";
import { refusalOf } from "./use-optimistic-toggle";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** How a row looks while a `keep` delete is waiting: dimmed and not pressable. Pair
 *  it with `inert` on the same element. */
export const removingRow = "pointer-events-none opacity-60";

export interface RemoveOptions {
    /** What the toast says when the server refuses without saying why. */
    readonly failure?: string;
    /** Keep the row on screen, marked by `isRemoving`, instead of hiding it. */
    readonly keep?: boolean;
    /** For a bulk removal the server can half do: the keys of the answer it did not
     *  remove. Those rows come back while the rest stay gone. */
    readonly kept?: (result: unknown) => readonly string[];
    /** Told once the server has dropped it. */
    readonly onRemoved?: (result: unknown) => void;
    /** Told on a refusal, after the row is back. Replaces the toast when given. */
    readonly onRefused?: (message: string) => void;
}

export interface OptimisticRemoval<T> {
    /** The list without the rows being removed, in its original order. */
    readonly items: T[];
    /** The same filter for a part of the list, such as one group of it. */
    readonly among: (part: readonly T[]) => T[];
    /** Resolves to whether the server went through with it. */
    readonly remove: (
        key: string | readonly string[],
        action: () => Promise<unknown>,
        options?: RemoveOptions
    ) => Promise<boolean>;
    /** Whether this row's removal is still waiting for the server. */
    readonly isRemoving: (key: string) => boolean;
}

interface Removal {
    readonly hidden: boolean;
    readonly settled: boolean;
}

export function useOptimisticRemove<T>(
    list: readonly T[],
    keyOf: (item: T) => string
): OptimisticRemoval<T> {
    const t = useTranslations("common");
    const toast = useToast();
    const [removals, setRemovals] = useState<ReadonlyMap<string, Removal>>(new Map());
    const flying = useRef(new Set<string>());
    const latest = useRef({ keyOf, t, toast });
    latest.current = { keyOf, t, toast };

    const mark = useCallback((keys: readonly string[], removal: Removal | null) => {
        setRemovals((current) => {
            const next = new Map(current);
            for (const key of keys) {
                if (removal) next.set(key, removal);
                else next.delete(key);
            }
            return next;
        });
    }, []);

    // Forgotten once the list itself no longer holds the row, so the same key added
    // again later shows, and a list that is slow to refresh never flashes it back.
    useEffect(() => {
        const present = new Set(list.map(latest.current.keyOf));
        const gone = [...removals].filter(([key, one]) => one.settled && !present.has(key));
        if (gone.length > 0)
            mark(
                gone.map(([key]) => key),
                null
            );
    }, [list, removals, mark]);

    const remove = useCallback<OptimisticRemoval<T>["remove"]>(
        async (key, action, options = {}) => {
            const keys = (typeof key === "string" ? [key] : key).filter(
                (one) => !flying.current.has(one)
            );
            if (keys.length === 0) return false;
            for (const one of keys) flying.current.add(one);
            const hidden = !options.keep;
            mark(keys, { hidden, settled: false });
            const result = await Promise.resolve()
                .then(action)
                .catch(() => ({ error: true }));
            for (const one of keys) flying.current.delete(one);
            const refused = refusalOf(result);
            if (refused) {
                mark(keys, null);
                const { t: say, toast: notes } = latest.current;
                const message = refused.message ?? options.failure ?? say("optimistic.failed");
                if (options.onRefused) options.onRefused(message);
                else notes.show({ title: message });
                return false;
            }
            const kept = new Set(options.kept?.(result) ?? []);
            mark(
                keys.filter((one) => kept.has(one)),
                null
            );
            mark(
                keys.filter((one) => !kept.has(one)),
                { hidden, settled: true }
            );
            options.onRemoved?.(result);
            return true;
        },
        [mark]
    );

    const among = useCallback(
        (part: readonly T[]) =>
            part.filter((item) => !removals.get(latest.current.keyOf(item))?.hidden),
        [removals]
    );
    const items = useMemo(() => among(list), [list, among]);
    const isRemoving = useCallback(
        (key: string) => removals.get(key)?.settled === false,
        [removals]
    );

    return { items, among, remove, isRemoving };
}
