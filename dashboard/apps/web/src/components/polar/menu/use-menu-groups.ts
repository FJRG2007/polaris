"use client";

/**
 * The menu's server groups, each asked for on its own so the quick ones show
 * while a slow one is still being read. Answers are kept while the composer
 * stays mounted, so typing back to a query does not ask again.
 */

import { MENU_PAGE } from "@/lib/polar/menu/rows";
import { useEffect, useRef, useState } from "react";
import type { MenuAnswer, MenuGroupId, MenuRow } from "@/lib/polar/menu/rows";

export interface MenuScope {
    readonly sessionId?: string | null;
    /** The repository a new Code task is about. */
    readonly repository?: string | null;
    readonly branch?: string;
}

export interface GroupState {
    readonly rows: MenuRow[];
    readonly more: boolean;
    readonly loading: boolean;
    readonly failed: boolean;
    readonly problem?: MenuAnswer["problem"];
}

const DEBOUNCE_MS = 150;
const CACHE_MOST = 60;
const CACHE_TTL_MS = 30_000;

export function useMenuGroups(
    groups: readonly MenuGroupId[],
    query: string,
    scope: MenuScope,
    server: string | null
) {
    const cache = useRef(new Map<string, { at: number; answer: MenuAnswer }>());
    const [, setTick] = useState(0);
    const [failed, setFailed] = useState<Record<string, true>>({});
    const [pages, setPages] = useState<Record<string, number>>({});

    const urlOf = (group: MenuGroupId, offset: number) => {
        const params = new URLSearchParams({ group, q: query });
        if (offset > 0) params.set("offset", String(offset));
        if (group === "files") {
            if (scope.sessionId) params.set("sessionId", scope.sessionId);
            else if (scope.repository != null) params.set("repository", scope.repository);
            if (scope.branch) params.set("branch", scope.branch);
        }
        if (group === "tools" && server) params.set("server", server);
        return `/api/polar/menu?${params.toString()}`;
    };
    const wanted = groups.flatMap((group) => {
        const count = pages[`${group}:${query}`] ?? 1;
        return Array.from({ length: count }, (_, at) => urlOf(group, at * MENU_PAGE));
    });
    const key = wanted.join("\n");

    useEffect(() => {
        if (!key) return;
        const now = Date.now();
        const missing = key.split("\n").filter((url) => {
            // One that failed waits for the retry: asked again on its own, a
            // server answering errors would be asked for ever.
            if (failed[url]) return false;
            const held = cache.current.get(url);
            return !held || now - held.at > CACHE_TTL_MS;
        });
        if (missing.length === 0) return;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            for (const url of missing) {
                fetch(url, { signal: controller.signal })
                    .then(async (response) => {
                        const answer = (await response.json()) as MenuAnswer;
                        if (!response.ok || !Array.isArray(answer?.rows)) throw new Error("menu");
                        cache.current.set(url, { at: Date.now(), answer });
                        const oldest = cache.current.keys().next().value;
                        if (cache.current.size > CACHE_MOST && oldest !== undefined) {
                            cache.current.delete(oldest);
                        }
                        setFailed((all) => {
                            if (!all[url]) return all;
                            const { [url]: _gone, ...rest } = all;
                            return rest;
                        });
                        setTick((tick) => tick + 1);
                    })
                    .catch(() => {
                        if (!controller.signal.aborted)
                            setFailed((all) => ({ ...all, [url]: true }));
                    });
            }
        }, DEBOUNCE_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [key, failed]);

    const stateOf = (group: MenuGroupId): GroupState => {
        const count = pages[`${group}:${query}`] ?? 1;
        const urls = Array.from({ length: count }, (_, at) => urlOf(group, at * MENU_PAGE));
        const answers = urls.map((url) => cache.current.get(url)?.answer);
        const broken = urls.some((url) => failed[url]);
        return {
            rows: answers.flatMap((answer) => answer?.rows ?? []),
            more: Boolean(answers.at(-1)?.more),
            loading: !broken && answers.some((answer) => !answer),
            failed: broken,
            problem: answers.find((answer) => answer?.problem)?.problem
        };
    };

    return {
        stateOf,
        more: (group: MenuGroupId) =>
            setPages((all) => ({
                ...all,
                [`${group}:${query}`]: (all[`${group}:${query}`] ?? 1) + 1
            })),
        retry: () => {
            setFailed({});
            cache.current.clear();
            setTick((tick) => tick + 1);
        }
    };
}
