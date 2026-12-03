"use client";

/**
 * The account's quicklinks, as the palette and the Comet settings section hold
 * them: the last list this browser saw paints first (localStorage), the
 * account's copy replaces it once it arrives, and a change is drawn at once and
 * put back if the server refuses it.
 */

import type * as core from "@polaris/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
    deleteQuicklinkAction,
    importQuicklinksAction,
    listQuicklinksAction,
    saveQuicklinkAction,
    type QuicklinkImportResult,
    type QuicklinksResult
} from "@/app/(app)/quicklink-actions";

const STORAGE_KEY = "polaris.launcher.quicklinks";

interface Cached {
    readonly quicklinks: core.Quicklink[];
    readonly orgs: { id: string; name: string }[];
}

function readCached(): Cached {
    try {
        const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Cached> | null;
        return {
            quicklinks: Array.isArray(parsed?.quicklinks) ? parsed.quicklinks : [],
            orgs: Array.isArray(parsed?.orgs) ? parsed.orgs : []
        };
    } catch {
        return { quicklinks: [], orgs: [] };
    }
}

function writeCached(value: Cached): void {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    } catch {
        // No storage here; the account's copy is still read on every open.
    }
}

export interface Quicklinks {
    readonly quicklinks: readonly core.Quicklink[];
    /** Organizations a quicklink may be shared with. */
    readonly orgs: readonly { id: string; name: string }[];
    /** Whether the account's copy has arrived since this opened. */
    readonly loaded: boolean;
    /** Add (no id) or change one; answers the refusal's sentence, or null when saved. */
    readonly save: (input: core.QuicklinkInput & { id?: string | null }) => Promise<string | null>;
    readonly remove: (id: string) => Promise<string | null>;
    readonly importFile: (entries: unknown, orgId: string | null) => Promise<QuicklinkImportResult>;
}

/** @param active - Read the account's copy when this turns true (the palette opening). */
export function useQuicklinks(active: boolean): Quicklinks {
    const [state, setState] = useState<Cached>({ quicklinks: [], orgs: [] });
    const [loaded, setLoaded] = useState(false);
    const held = useRef(state);
    held.current = state;

    useEffect(() => setState(readCached()), []);

    useEffect(() => {
        if (!active) return;
        let live = true;
        void listQuicklinksAction()
            .then((answer) => {
                if (!live) return;
                setState(answer);
                setLoaded(true);
                writeCached(answer);
            })
            .catch((caught: unknown) => console.error(caught));
        return () => {
            live = false;
        };
    }, [active]);

    const apply = useCallback(
        async (optimistic: (current: core.Quicklink[]) => core.Quicklink[], run: () => Promise<QuicklinksResult>) => {
            const before = held.current;
            setState({ ...before, quicklinks: optimistic(before.quicklinks) });
            const answer = await run().catch(() => ({ error: "" }));
            if ("error" in answer) {
                setState(before);
                return answer.error || null;
            }
            const next = { ...held.current, quicklinks: answer.quicklinks };
            setState(next);
            writeCached(next);
            return null;
        },
        []
    );

    const save = useCallback(
        (input: core.QuicklinkInput & { id?: string | null }) =>
            apply(
                (current) =>
                    input.id
                        ? current.map((quicklink) =>
                              quicklink.id === input.id
                                  ? {
                                        ...quicklink,
                                        name: input.name,
                                        link: input.link,
                                        icon: input.icon ?? null,
                                        openWith: input.openWith ?? "default",
                                        alias: input.alias ?? null
                                    }
                                  : quicklink
                          )
                        : current,
                () => saveQuicklinkAction(input)
            ),
        [apply]
    );

    const remove = useCallback(
        (id: string) =>
            apply(
                (current) => current.filter((quicklink) => quicklink.id !== id),
                () => deleteQuicklinkAction({ id })
            ),
        [apply]
    );

    const importFile = useCallback(async (entries: unknown, orgId: string | null) => {
        const answer = await importQuicklinksAction({ entries, orgId }).catch(() => ({ error: "" }));
        if (!("error" in answer)) {
            const next = { ...held.current, quicklinks: answer.quicklinks };
            setState(next);
            writeCached(next);
        }
        return answer;
    }, []);

    return { quicklinks: state.quicklinks, orgs: state.orgs, loaded, save, remove, importFile };
}
