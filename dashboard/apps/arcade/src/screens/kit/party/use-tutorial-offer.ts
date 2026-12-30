"use client";

/**
 * Whether to offer a game's tutorial unasked: only the first time an account
 * opens the game. The browser answers at once where it already knows; the
 * account is asked otherwise, so a second device does not offer it again.
 */

import { useCallback, useEffect, useState } from "react";
import type { PartyKind } from "../../../lib/party/schema";

const CACHE_KEY = "polaris.arcade.tutorials";
const URL_PATH = "/api/arcade/tutorials";

function cached(): string[] {
    try {
        const stored: unknown = JSON.parse(window.localStorage.getItem(CACHE_KEY) ?? "[]");
        return Array.isArray(stored) ? stored.filter((each) => typeof each === "string") : [];
    } catch {
        return [];
    }
}

function remember(kind: PartyKind): void {
    try {
        const seen = new Set(cached()).add(kind);
        window.localStorage.setItem(CACHE_KEY, JSON.stringify([...seen]));
    } catch {
        // No storage (private mode): the account's record still applies
    }
}

export function useTutorialOffer(kind: PartyKind): [offered: boolean, dismiss: () => void] {
    const [offered, setOffered] = useState<PartyKind | null>(null);

    useEffect(() => {
        if (cached().includes(kind)) return;
        let live = true;
        const ask = async () => {
            const response = await fetch(`${URL_PATH}?kind=${kind}`, { cache: "no-store" });
            if (!response.ok) return false;
            return ((await response.json()) as { seen?: unknown }).seen === true;
        };
        // Offline: the browser's record is all there is
        void ask()
            .catch(() => false)
            .then((seen) => {
                if (!live) return;
                remember(kind);
                if (seen) return;
                setOffered(kind);
                void fetch(URL_PATH, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ kind })
                }).catch(() => undefined);
            });
        return () => {
            live = false;
        };
    }, [kind]);

    const dismiss = useCallback(() => setOffered(null), []);
    return [offered === kind, dismiss];
}
