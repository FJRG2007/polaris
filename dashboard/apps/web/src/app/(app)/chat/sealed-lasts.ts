"use client";

/**
 * Opening the conversation list's last lines together (`/api/chat/sealed-lasts`).
 *
 * Every row of the list opens its own last message, and each one asked the
 * delivery route on its own (`read-sealed`): a list of many sealed
 * conversations spent the account's MLS rate limit on one load. The rows that
 * ask within `GATHER_MS` of each other are fetched in one request, handed to
 * the device (`handSealed`), and then opened - which, with the rows already
 * here, asks the delivery route nothing. A request that fails leaves each row
 * to open the way it always did.
 */

import * as sealedChat from "@/lib/chat/e2ee/sealed-chat";
import type { SealedWire } from "@/lib/chat/e2ee/mls-client";

/** How long the first row waits for the others mounted with it. */
export const GATHER_MS = 30;
/** The most asked in one request (`MAX_SEALED_LASTS` on the server). */
export const LASTS_PER_REQUEST = 60;

interface Asked {
    readonly channelId: string;
    readonly ref: { readonly id: string; readonly editedAt?: string };
    readonly resolve: () => void;
    readonly reject: (caught: unknown) => void;
}

let waiting: Asked[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

/** What fetches the rows: the route, or a test's stand-in. */
export type LastsFetch = (lasts: readonly { channelId: string; id: string }[]) => Promise<Record<string, readonly SealedWire[]> | null>;

const routeFetch: LastsFetch = async (lasts) => {
    const response = await fetch("/api/chat/sealed-lasts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lasts })
    }).catch(() => null);
    if (!response?.ok) return null;
    const answer = (await response.json().catch(() => null)) as { lasts?: Record<string, readonly SealedWire[]> } | null;
    return answer?.lasts ?? null;
};

let fetchLasts: LastsFetch = routeFetch;

/** For a test: what fetches the rows (the route when not given). */
export function setLastsFetch(next: LastsFetch | null): void {
    fetchLasts = next ?? routeFetch;
}

/**
 * Open one conversation's last sealed message, together with the others asked
 * now: settles as `sealedChat.openSealed` would for it alone.
 */
export function openLast(channelId: string, ref: { readonly id: string; readonly editedAt?: string }): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        waiting.push({ channelId, ref, resolve, reject });
        timer ??= setTimeout(() => void flush(), GATHER_MS);
    });
}

async function flush(): Promise<void> {
    timer = null;
    const asked = waiting;
    waiting = [];
    for (let at = 0; at < asked.length; at += LASTS_PER_REQUEST) await openTogether(asked.slice(at, at + LASTS_PER_REQUEST));
}

async function openTogether(asked: readonly Asked[]): Promise<void> {
    const rows = await fetchLasts(asked.map((one) => ({ channelId: one.channelId, id: one.ref.id }))).catch(() => null);
    const byChannel = new Map<string, Asked[]>();
    for (const one of asked) byChannel.set(one.channelId, [...(byChannel.get(one.channelId) ?? []), one]);
    await Promise.all(
        [...byChannel].map(async ([channelId, ones]) => {
            // Handed first: opening them then reads nothing more from the delivery route.
            if (rows?.[channelId]) sealedChat.handSealed(channelId, rows[channelId]);
            try {
                await sealedChat.openSealed(channelId, ones.map((one) => one.ref));
                for (const one of ones) one.resolve();
            } catch (caught) {
                for (const one of ones) one.reject(caught);
            }
        })
    );
}
