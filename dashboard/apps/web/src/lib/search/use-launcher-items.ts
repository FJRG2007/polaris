"use client";

/**
 * The account's favorites, aliases and hotkeys, as the palette and the Comet
 * settings section hold them.
 *
 * The last list this browser saw paints first (localStorage), the account's
 * copy replaces it once it arrives, and a change is drawn at once and put back
 * if the server refuses it.
 */

import type * as core from "@polaris/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
    listLauncherItemsAction,
    orderLauncherFavoritesAction,
    resetLauncherRankingAction,
    saveLauncherItemAction,
    type LauncherItemsResult
} from "@/app/(app)/launcher-item-actions";

const STORAGE_KEY = "polaris.launcher.items";

function readCached(): core.LauncherItem[] {
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? (parsed as core.LauncherItem[]) : [];
    } catch {
        return [];
    }
}

function writeCached(items: readonly core.LauncherItem[]): void {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
        // No storage here; the account's copy is still read on every open.
    }
}

export interface LauncherItems {
    readonly items: readonly core.LauncherItem[];
    /** Change one row; answers the refusal's sentence, or null when it was saved. */
    readonly save: (patch: core.LauncherItemPatch) => Promise<string | null>;
    readonly order: (hrefs: readonly string[]) => Promise<string | null>;
    readonly resetRanking: (href: string) => Promise<boolean>;
}

/** @param active - Read the account's copy when this turns true (the palette opening). */
export function useLauncherItems(active: boolean): LauncherItems {
    const [items, setItems] = useState<readonly core.LauncherItem[]>([]);
    const held = useRef(items);
    held.current = items;

    useEffect(() => setItems(readCached()), []);

    useEffect(() => {
        if (!active) return;
        let live = true;
        void listLauncherItemsAction()
            .then((answer) => {
                if (!live) return;
                setItems(answer.items);
                writeCached(answer.items);
            })
            .catch((caught: unknown) => console.error(caught));
        return () => {
            live = false;
        };
    }, [active]);

    const apply = useCallback(
        async (
            optimistic: (current: readonly core.LauncherItem[]) => core.LauncherItem[],
            run: () => Promise<LauncherItemsResult>
        ): Promise<string | null> => {
            const before = held.current;
            setItems(optimistic(before));
            const answer = await run().catch(() => ({ error: "" }));
            if ("error" in answer) {
                setItems(before);
                return answer.error || null;
            }
            setItems(answer.items);
            writeCached(answer.items);
            return null;
        },
        []
    );

    const save = useCallback(
        (patch: core.LauncherItemPatch) =>
            apply(
                (current) => {
                    const existing = current.find((item) => item.href === patch.href);
                    const next: core.LauncherItem = {
                        href: patch.href,
                        label: patch.label,
                        favorite: patch.favorite ?? existing?.favorite ?? false,
                        position: existing?.favorite ? existing.position : Number.MAX_SAFE_INTEGER,
                        alias: patch.alias === undefined ? (existing?.alias ?? null) : patch.alias,
                        hotkey: patch.hotkey === undefined ? (existing?.hotkey ?? null) : patch.hotkey
                    };
                    return [...current.filter((item) => item.href !== patch.href), next];
                },
                () => saveLauncherItemAction(patch)
            ),
        [apply]
    );

    const order = useCallback(
        (hrefs: readonly string[]) =>
            apply(
                (current) =>
                    current.map((item) => (hrefs.includes(item.href) ? { ...item, position: hrefs.indexOf(item.href) } : item)),
                () => orderLauncherFavoritesAction({ hrefs })
            ),
        [apply]
    );

    const resetRanking = useCallback(
        (href: string) => resetLauncherRankingAction({ href }).then((answer) => answer.ok).catch(() => false),
        []
    );

    return { items, save, order, resetRanking };
}
