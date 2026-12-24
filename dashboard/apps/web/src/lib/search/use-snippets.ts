"use client";

/**
 * The account's snippets, as the palette and the Comet settings section hold
 * them: the last list this browser saw paints first (localStorage), the
 * account's copy replaces it once it arrives, and a change is drawn at once and
 * put back if the server refuses it.
 */

import type * as core from "@polaris/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
    deleteSnippetAction,
    importSnippetsAction,
    listSnippetsAction,
    saveSnippetAction,
    type SnippetImportResult,
    type SnippetsResult
} from "@/app/(app)/snippet-actions";

const STORAGE_KEY = "polaris.launcher.snippets";

interface Cached {
    readonly snippets: core.LauncherSnippet[];
    readonly orgs: { id: string; name: string }[];
}

function readCached(): Cached {
    try {
        const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Cached> | null;
        return {
            snippets: Array.isArray(parsed?.snippets) ? parsed.snippets : [],
            orgs: Array.isArray(parsed?.orgs) ? parsed.orgs : []
        };
    } catch {
        return { snippets: [], orgs: [] };
    }
}

function writeCached(value: Cached): void {
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    } catch {
        // No storage here; the account's copy is still read on every open.
    }
}

export interface Snippets {
    readonly snippets: readonly core.LauncherSnippet[];
    /** Organizations a snippet may be shared with. */
    readonly orgs: readonly { id: string; name: string }[];
    /** Whether the account's copy has arrived since this opened. */
    readonly loaded: boolean;
    /** Add (no id) or change one; answers the refusal's sentence, or null when saved. */
    readonly save: (input: core.SnippetInput & { id?: string | null }) => Promise<string | null>;
    readonly remove: (id: string) => Promise<string | null>;
    readonly importFile: (entries: unknown, orgId: string | null) => Promise<SnippetImportResult>;
}

/** @param active - Read the account's copy when this turns true (the palette opening). */
export function useSnippets(active: boolean): Snippets {
    const [state, setState] = useState<Cached>({ snippets: [], orgs: [] });
    const [loaded, setLoaded] = useState(false);
    const held = useRef(state);
    held.current = state;

    useEffect(() => setState(readCached()), []);

    useEffect(() => {
        if (!active) return;
        let live = true;
        void listSnippetsAction()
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
        async (optimistic: (current: core.LauncherSnippet[]) => core.LauncherSnippet[], run: () => Promise<SnippetsResult>) => {
            const before = held.current;
            setState({ ...before, snippets: optimistic(before.snippets) });
            const answer = await run().catch(() => ({ error: "" }));
            if ("error" in answer) {
                setState(before);
                return answer.error || null;
            }
            const next = { ...held.current, snippets: answer.snippets };
            setState(next);
            writeCached(next);
            return null;
        },
        []
    );

    const save = useCallback(
        (input: core.SnippetInput & { id?: string | null }) =>
            apply(
                (current) =>
                    input.id
                        ? current.map((snippet) =>
                              snippet.id === input.id
                                  ? { ...snippet, name: input.name, text: input.text, keyword: input.keyword ?? null }
                                  : snippet
                          )
                        : current,
                () => saveSnippetAction(input)
            ),
        [apply]
    );

    const remove = useCallback(
        (id: string) =>
            apply(
                (current) => current.filter((snippet) => snippet.id !== id),
                () => deleteSnippetAction({ id })
            ),
        [apply]
    );

    const importFile = useCallback(async (entries: unknown, orgId: string | null) => {
        const answer = await importSnippetsAction({ entries, orgId }).catch(() => ({ error: "" }));
        if (!("error" in answer)) {
            const next = { ...held.current, snippets: answer.snippets };
            setState(next);
            writeCached(next);
        }
        return answer;
    }, []);

    return { snippets: state.snippets, orgs: state.orgs, loaded, save, remove, importFile };
}
