/**
 * A conversation's pages, asked for through a route.
 *
 * These were server actions, and a tab runs its server actions one at a time:
 * opening a conversation or loading the page above it waited behind whatever
 * else the screen had sent - the typing signal, the rail's reread on every
 * frame, a reaction - each a full round trip of its own. On a busy
 * conversation "Loading earlier messages" sat there for as long as that queue
 * was. A request runs beside them, and can be let go of when the reader moves
 * to another conversation.
 *
 * The answers keep the actions' shape. `undefined` is a read canceled on the
 * way, which the caller drops; a failure to reach the server throws, as the
 * action did.
 */

import type { ChatChannelView } from "@/lib/chat/chat-service";
import type { ChatNewerPage, ChatPage } from "@/lib/chat/messages";
import type { SealedWireJson } from "@/lib/chat/e2ee/sealed-messages";

/** The header the unlock proof travels in, never the address: addresses are logged. */
export const UNLOCK_HEADER = "x-polaris-chat-unlock";

export interface NewestRead {
    readonly page?: ChatPage;
    readonly channel?: ChatChannelView | null;
    readonly error?: string;
}

export interface SinceRead {
    readonly page?: ChatNewerPage;
    /** The page's sealed rows, for the device to open without asking again. */
    readonly sealed?: readonly SealedWireJson[];
    readonly error?: string;
}

async function ask<T>(
    channelId: string,
    query: Record<string, string>,
    proof: string | null | undefined,
    signal?: AbortSignal
): Promise<T | undefined> {
    const search = new URLSearchParams(query).toString();
    const url = `/api/chat/channels/${encodeURIComponent(channelId)}/history${search ? `?${search}` : ""}`;
    let response: Response;
    try {
        response = await fetch(url, {
            cache: "no-store",
            headers: proof ? { [UNLOCK_HEADER]: proof } : {},
            signal
        });
    } catch (caught) {
        if (signal?.aborted) return undefined;
        throw caught;
    }
    // A refusal comes back as an answer with a sentence in it; anything else
    // is the server not answering, which the screen treats as a failed action.
    if (!response.ok) throw new Error(`chat history: ${response.status}`);
    try {
        return (await response.json()) as T;
    } catch (caught) {
        if (signal?.aborted) return undefined;
        throw caught;
    }
}

/** The newest page, and the conversation itself for its header. */
export function readNewestPage(
    channelId: string,
    proof?: string | null,
    signal?: AbortSignal
): Promise<NewestRead | undefined> {
    return ask<NewestRead>(channelId, {}, proof, signal);
}

/** The page above `before`. */
export function readOlderPage(
    channelId: string,
    before: string,
    proof?: string | null,
    signal?: AbortSignal
): Promise<NewestRead | undefined> {
    return ask<NewestRead>(channelId, { before }, proof, signal);
}

/** What was said after `after`. */
export function readSincePage(
    channelId: string,
    after: string,
    proof?: string | null,
    signal?: AbortSignal
): Promise<SinceRead | undefined> {
    return ask<SinceRead>(channelId, { after }, proof, signal);
}
