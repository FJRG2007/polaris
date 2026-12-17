"use client";

/**
 * What somebody changed on a router and has not applied yet, kept in the browser
 * so leaving the screen or a reload does not throw it away.
 *
 * Only ever offered back over the plan it was made from: if the router was
 * changed since, applying an old draft would undo that change, so it is dropped.
 * Whatever is read back is parsed, since this is storage anybody at the browser
 * can edit. Wi-Fi passwords are never written here; they are typed again.
 */

import { useCallback, useEffect, useState } from "react";

const PREFIX = "polaris.router-draft.v1:";

function read<T>(key: string, base: string, parse: (value: unknown) => T | null): T | null {
    try {
        const raw = window.localStorage.getItem(PREFIX + key);
        if (!raw) return null;
        const kept = JSON.parse(raw) as { base?: unknown; plan?: unknown } | null;
        const plan = kept?.base === base ? parse(kept.plan) : null;
        if (plan === null) window.localStorage.removeItem(PREFIX + key);
        return plan;
    } catch {
        // No storage, or text that is not ours: there is nothing to resume.
        return null;
    }
}

function write(key: string, base: string, plan: unknown): void {
    try {
        if (plan === null) window.localStorage.removeItem(PREFIX + key);
        else window.localStorage.setItem(PREFIX + key, JSON.stringify({ base, plan }));
    } catch {
        // Only resuming is lost; the draft on screen is untouched.
    }
}

/**
 * The draft over `saved`, and how to change it; null is no draft. `parse` must be
 * a function defined outside the component.
 */
export function usePlanDraft<T>(
    key: string,
    saved: T | null,
    parse: (value: unknown) => T | null
): readonly [T | null, (next: T | null) => void] {
    const [draft, setDraft] = useState<T | null>(null);
    const base = saved === null ? null : JSON.stringify(saved);

    useEffect(() => {
        if (base === null) return;
        const kept = read(key, base, parse);
        // What is on screen wins over what was kept.
        if (kept !== null) setDraft((now) => now ?? kept);
    }, [key, base, parse]);

    const change = useCallback(
        (next: T | null) => {
            setDraft(next);
            if (base === null) return;
            write(key, base, next !== null && JSON.stringify(next) !== base ? next : null);
        },
        [key, base]
    );
    return [draft, change];
}
