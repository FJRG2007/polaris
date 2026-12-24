"use client";

/**
 * The online sound library in a call's soundboard, read the way the GIF picker
 * reads its service: what is popular before anything is typed, the search
 * results once something is, more on demand, and none of it naming where it
 * comes from. Every request goes through this server (`/api/chat/myinstants`).
 *
 * Answers are kept for as long as the page is open, outside the component,
 * because the picker is unmounted each time it closes and the popular list is
 * the same one it showed a moment ago.
 */

import { readPoll } from "@/lib/poll-fetch";
import * as mi from "@/lib/chat/myinstants";
import { useEffect, useState } from "react";

/** How long typing has to pause before the library is searched. */
const DEBOUNCE_MS = 350;
/** The most answers kept on this page; past it the oldest go. */
const KEPT = 100;

const answers = new Map<string, mi.MyInstantsPage>();

function keep(key: string, page: mi.MyInstantsPage): void {
    answers.delete(key);
    answers.set(key, page);
    if (answers.size > KEPT) answers.delete(answers.keys().next().value!);
}

type Answer = { page?: mi.MyInstantsPage; failure?: mi.MyInstantsFailure; error?: string };

export interface SoundLibrary {
    /** What is shown for the text as it stands: popular, or its results. */
    readonly results: readonly mi.MyInstantsResult[];
    readonly loading: boolean;
    /** Why nothing more came back, or null. */
    readonly failure: mi.MyInstantsFailure | null;
    readonly hasMore: boolean;
    readonly more: () => void;
    readonly retry: () => void;
}

/** The text as the library is asked it: empty (popular) under two letters. */
export function libraryQuery(text: string): string {
    const next = mi.normalizeQuery(text);
    return next.length < mi.MYINSTANTS_QUERY_MIN ? "" : next.slice(0, mi.MYINSTANTS_QUERY_MAX);
}

/** A readable name from a slug, for a starred sound whose name this browser
 *  never saw: `vine-boom-sound-70972` is "Vine boom sound". */
export function nameFromSlug(slug: string): string {
    const words = slug.replace(/-\d+$/, "").replace(/[-_]+/g, " ").trim();
    return words ? words[0]!.toUpperCase() + words.slice(1) : slug;
}

export function useSoundLibrary(meetingId: string, text: string, enabled: boolean): SoundLibrary {
    const [query, setQuery] = useState(() => libraryQuery(text));
    const [paging, setPaging] = useState({ query: "", page: 1 });
    const [shown, setShown] = useState<{ query: string; results: readonly mi.MyInstantsResult[]; hasMore: boolean }>({
        query: "",
        results: [],
        hasMore: false
    });
    const [loading, setLoading] = useState(false);
    const [failure, setFailure] = useState<mi.MyInstantsFailure | null>(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const next = libraryQuery(text);
        // Back to popular at once; a search waits for a pause in the typing.
        const timer = window.setTimeout(() => setQuery(next), next ? DEBOUNCE_MS : 0);
        return () => window.clearTimeout(timer);
    }, [text]);

    const page = paging.query === query ? paging.page : 1;

    useEffect(() => {
        if (!enabled) return;
        const key = `${query}|${page}`;
        const apply = (answer: mi.MyInstantsPage) =>
            setShown((before) => {
                const earlier = page > 1 && before.query === query ? before.results : [];
                const seen = new Set(earlier.map((one) => one.slug));
                return {
                    query,
                    results: [...earlier, ...answer.results.filter((one) => !seen.has(one.slug))],
                    hasMore: answer.hasMore
                };
            });
        setFailure(null);
        const known = answers.get(key);
        if (known) {
            apply(known);
            setLoading(false);
            return;
        }
        const controller = new AbortController();
        setLoading(true);
        readPoll<Answer>("/api/chat/myinstants", { meetingId, q: query, page: String(page) }, controller.signal)
            .then((answer) => {
                if (!answer.page) return setFailure(answer.failure ?? "unavailable");
                keep(key, answer.page);
                apply(answer.page);
            })
            .catch(() => {
                if (!controller.signal.aborted) setFailure("unavailable");
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });
        return () => controller.abort();
    }, [enabled, meetingId, query, page, attempt]);

    const current = shown.query === query;
    return {
        results: current ? shown.results : [],
        loading: loading || (enabled && !current && failure === null),
        failure,
        hasMore: current && shown.hasMore,
        more: () => {
            if (!loading && current && shown.hasMore) setPaging({ query, page: page + 1 });
        },
        retry: () => setAttempt((count) => count + 1)
    };
}
