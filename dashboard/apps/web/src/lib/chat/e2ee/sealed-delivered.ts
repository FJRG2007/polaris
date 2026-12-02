/**
 * The second tick for sealed messages, said by the device that opened them.
 *
 * The server cannot tell a sealed message reached a device from the stream
 * alone - having the ciphertext is not having the message - so it leaves the
 * mark short of it (`lib/chat/delivered.ts`) and this device says which ones
 * it decrypted, gathered into one request a burst. The body is shared with the
 * route that takes it (`/api/chat/delivered`).
 */

import { z } from "zod";
import * as core from "@polaris/core";

/** Messages named per conversation, most. A page of a sealed read. */
export const MAX_OPENED_PER_CHANNEL = 200;

/** "This device opened these sealed messages." */
export const sealedDeliveredSchema = z.object({
    opened: z
        .array(
            z.object({
                channelId: z.string().uuid(),
                messageIds: z.array(z.string().uuid()).min(1).max(MAX_OPENED_PER_CHANNEL)
            })
        )
        .min(1)
        .max(core.MAX_CHAT_DELIVERED)
});

export type SealedDeliveredInput = z.infer<typeof sealedDeliveredSchema>;

/** How long opens are gathered before they are said. */
export const OPENED_SETTLE_MS = 250;

const DELIVERED_PATH = "/api/chat/delivered";

const queued = new Map<string, Set<string>>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** What is queued, as the request body, taken off the queue. */
export function takeOpened(): SealedDeliveredInput | null {
    const opened: { channelId: string; messageIds: string[] }[] = [];
    for (const [channelId, ids] of queued) {
        if (opened.length >= core.MAX_CHAT_DELIVERED) break;
        const messageIds = [...ids].slice(0, MAX_OPENED_PER_CHANNEL);
        for (const id of messageIds) ids.delete(id);
        if (ids.size === 0) queued.delete(channelId);
        opened.push({ channelId, messageIds });
    }
    return opened.length ? { opened } : null;
}

/**
 * Note that this device opened these sealed messages. Said a moment later with
 * every other open of the burst; a request that fails puts them back for the
 * next one. The server ignores the device's own messages and anything already
 * marked, so saying one twice costs nothing.
 */
export function noteOpened(channelId: string, messageIds: readonly string[], send: typeof fetch = (input, init) => fetch(input, init)): void {
    if (messageIds.length === 0) return;
    queue(channelId, messageIds);
    if (timer) return;
    timer = setTimeout(() => {
        timer = null;
        void flushOpened(send);
    }, OPENED_SETTLE_MS);
}

/** Say what is queued now. Exported for tests. */
export async function flushOpened(send: typeof fetch = (input, init) => fetch(input, init)): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    const body = takeOpened();
    if (!body) return;
    const ok = await send(DELIVERED_PATH, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        keepalive: true
    })
        .then((response) => response.ok)
        .catch(() => false);
    // Kept for the next open rather than lost: one tick is what the sender sees until then.
    if (!ok) for (const entry of body.opened) queue(entry.channelId, entry.messageIds);
}

function queue(channelId: string, messageIds: readonly string[]): void {
    const set = queued.get(channelId) ?? new Set<string>();
    for (const id of messageIds) set.add(id);
    queued.set(channelId, set);
}
