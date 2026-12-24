"use client";

/**
 * What somebody changed on a router and has not applied yet, kept in the browser
 * so leaving the screen or a reload does not throw it away.
 *
 * Only ever offered back over the plan it was made from: if the router was
 * changed since, applying an old draft would undo that change, so it is dropped,
 * on screen too, and the screen says so. Whatever is read back is parsed, since this is storage anybody
 * at the browser can edit. Wi-Fi passwords are never written here, only which
 * networks had one typed, so the screen asks for it again. Per account, and gone
 * after `KEEP_MS` or with the router.
 */

import { z } from "zod";
import { useSessionScope } from "@/components/session-scope";
import { useCallback, useEffect, useRef, useState } from "react";

const PREFIX = "polaris.router-draft.v1:";
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const NONE: readonly string[] = [];

const keptSchema = z.object({
    /** A fingerprint of the plan it was made over, never that plan itself. */
    base: z.string(),
    savedAt: z.number(),
    plan: z.unknown(),
    typed: z.array(z.string())
});
type Kept = z.infer<typeof keptSchema>;

interface Held<T> {
    readonly key: string;
    readonly base: string;
    readonly plan: T | null;
    /** The networks whose Wi-Fi password was typed into this draft. */
    readonly typed: readonly string[];
    /** What this tab last read or wrote in storage: anything else there is another tab's. */
    readonly stored: string | null;
}

/** FNV-1a and the length: enough to tell two plans of one router apart. */
function fingerprint(text: string): string {
    let value = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1)
        value = Math.imul(value ^ text.charCodeAt(index), 0x01000193) >>> 0;
    return `${text.length}-${value.toString(36)}`;
}

/** What storage holds for a draft, or null when nothing does. */
function raw(key: string): string | null {
    try {
        return window.localStorage.getItem(PREFIX + key);
    } catch {
        return null;
    }
}

/** The entry under a full storage key, or null when it is too old or not ours. */
function entry(name: string): Kept | null {
    try {
        const parsed = keptSchema.safeParse(JSON.parse(window.localStorage.getItem(name) ?? ""));
        return parsed.success && Date.now() - parsed.data.savedAt < KEEP_MS ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Removes every kept draft `drop` says to. */
function sweep(drop: (name: string) => boolean): void {
    try {
        const names = Array.from({ length: window.localStorage.length }, (_, index) =>
            window.localStorage.key(index)
        );
        for (const name of names)
            if (name?.startsWith(PREFIX) && drop(name)) window.localStorage.removeItem(name);
    } catch {
        // No storage, so nothing is kept in it.
    }
}

/** Forgets every draft kept for a router, once it is removed from Polaris. */
export function forgetPlanDrafts(routerId: string): void {
    sweep((name) => name.endsWith(`:${routerId}`));
}

/**
 * Keeps a draft, or forgets it once it says nothing new, and answers what storage now
 * holds of this tab. Forgetting leaves a draft another tab kept since where it is.
 */
function write({ key, base, plan, typed, stored }: Held<unknown>): string | null {
    try {
        if (plan === null || JSON.stringify(plan) === base) {
            if (raw(key) === stored) window.localStorage.removeItem(PREFIX + key);
            return null;
        }
        const kept: Kept = {
            base: fingerprint(base),
            savedAt: Date.now(),
            plan,
            typed: [...typed]
        };
        const text = JSON.stringify(kept);
        window.localStorage.setItem(PREFIX + key, text);
        return text;
    } catch {
        // Only resuming is lost; the draft on screen is untouched.
        return stored;
    }
}

/**
 * The draft over `saved`, how to change it, and the networks whose Wi-Fi password
 * was typed into it; a null draft is none. `confirmed` is whether the server
 * answered with `saved`: until then it may be an old copy, so a draft kept over
 * another plan is left alone. The last value says a draft was just dropped because
 * the plan under it changed. `parse` must be a function defined outside the
 * component.
 */
export function usePlanDraft<T>(
    name: string,
    saved: T | null,
    parse: (value: unknown) => T | null,
    confirmed: boolean
): readonly [T | null, (next: T | null, typed?: string) => void, readonly string[], boolean] {
    const key = `${useSessionScope()}:${name}`;
    const base = saved === null ? null : JSON.stringify(saved);
    const [held, setHeld] = useState<Held<T> | null>(null);
    const [dropped, setDropped] = useState<string | null>(null);
    const latest = useRef<Held<T> | null>(null);
    const put = useCallback((next: Held<T>) => {
        latest.current = next;
        setHeld(next);
    }, []);

    useEffect(() => {
        if (base === null) return;
        const now = latest.current?.key === key ? latest.current : null;
        // What is on screen wins over what was kept.
        if (now && now.base === base && now.plan !== null) {
            const theirs = raw(key) === now.stored ? null : entry(PREFIX + key);
            // Another tab's newer draft over this same plan is not written over.
            if (confirmed && theirs?.base !== fingerprint(base))
                put({ ...now, stored: write(now) });
            return;
        }
        sweep((one) => entry(one) === null);
        const stored = raw(key);
        const kept = entry(PREFIX + key);
        const plan = kept?.base === fingerprint(base) ? parse(kept.plan) : null;
        const theirs = now !== null && now.stored !== stored;
        if (kept && plan !== null) put({ key, base, plan, typed: kept.typed, stored });
        // A draft storage could not take was only on screen, and is lost just the same.
        else if (confirmed && ((kept && !theirs) || (now && now.plan !== null))) {
            const gone = {
                key,
                base,
                plan: null,
                typed: NONE,
                stored: theirs ? now.stored : stored
            };
            put({ ...gone, stored: write(gone) });
            setDropped(key);
        }
    }, [key, base, parse, confirmed, put]);

    const change = useCallback(
        (plan: T | null, typed?: string) => {
            if (base === null) return;
            setDropped(null);
            const now = latest.current;
            const ours = now?.key === key ? now : null;
            const before = ours?.base === base ? ours.typed : NONE;
            const ids = typed === undefined ? before : [...new Set([...before, typed])];
            const next = {
                key,
                base,
                plan,
                typed: plan === null ? NONE : ids,
                stored: ours?.stored ?? null
            };
            const kept = confirmed ? null : entry(PREFIX + key);
            const writes = !kept || kept.base === fingerprint(base);
            put(writes ? { ...next, stored: write(next) } : next);
        },
        [key, base, confirmed, put]
    );

    const current = held?.key === key && held.base === base ? held : null;
    return [current?.plan ?? null, change, current?.typed ?? NONE, dropped === key];
}
