"use client";

/**
 * The person's own session tags, for a filter: read once per mount, null
 * until the answer (or for a person who may not read sessions). Bounded on
 * the server (`SESSION_TAG_LIST_MAX`), so a `Select` can hold them all.
 */

import { useCallback, useEffect, useState } from "react";
import { readLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";

export function useSessionTags(): string[] | null {
    return useSessionTagList().tags;
}

export function useSessionTagList(): { tags: string[] | null; reload: () => void } {
    const [tags, setTags] = useState<string[] | null>(null);
    const [version, setVersion] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        readLifecycle<{ tags?: string[]; error?: string }>("/api/polar/code/tags", {}, controller.signal)
            .then((answer) => setTags(answer.tags ?? []))
            .catch(() => {
                if (!controller.signal.aborted) setTags([]);
            });
        return () => controller.abort();
    }, [version]);
    const reload = useCallback(() => setVersion((value) => value + 1), []);
    return { tags, reload };
}
