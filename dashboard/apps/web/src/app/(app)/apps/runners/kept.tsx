"use client";

/**
 * What a Runners screen last showed in this tab, so going back to it paints that
 * at once while the server answers. `Keep` writes it, `useKept` reads it.
 */

import { useEffect, useState } from "react";
import { writeSnapshot } from "@/lib/snapshot-cache";
import { useKeptSnapshot } from "@/components/use-live-resource";

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const named = (name: string) => `runners.${name}`;

export function Keep({ name, value }: { name: string; value: unknown }) {
    useEffect(() => writeSnapshot(named(name), value), [name, value]);
    return null;
}

export function useKept<T>(name: string): T | null {
    const [held, setHeld] = useState<{ name: string; value: T } | null>(null);
    useKeptSnapshot<T>(named(name), MAX_AGE_MS, (kept) => setHeld({ name, value: kept.value }));
    return held?.name === name ? held.value : null;
}
