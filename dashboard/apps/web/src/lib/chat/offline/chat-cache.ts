"use client";

/**
 * The chat's own use of the local store: the conversation list and the newest
 * messages of each conversation, painted before the network answers.
 *
 * A conversation behind the reader's chat lock is never written here, and one
 * that becomes locked is forgotten: the lock is a promise that nothing of it is
 * readable without the code, on this device included. A disappearing message
 * past its time is dropped on the way out, so a copy never outlives the one on
 * the server.
 */

import { snapshotBuild } from "@/lib/snapshot-cache";
import { AT_REST_KIND } from "@/lib/offline/at-rest";
import type { ChatMessageView } from "@/lib/chat/messages";
import { createLocalStore, indexedDbStore, type LocalStoreLimits } from "./local-store";

/** How many of a conversation's newest messages are kept. */
export const CACHED_MESSAGES_PER_CHANNEL = 50;

const DAY_MS = 24 * 3_600_000;

export const CHAT_STORE_LIMITS: LocalStoreLimits = {
    lists: { entries: 1, maxAgeMs: 30 * DAY_MS, buildBound: true },
    messages: { entries: 80, maxAgeMs: 30 * DAY_MS, buildBound: true },
    outbox: { entries: 500, maxAgeMs: 30 * DAY_MS, buildBound: false },
    // The key the outbox's words are sealed under (`lib/offline/at-rest`):
    // read with every entry, and outlives them, so it is never dropped first.
    [AT_REST_KIND]: { entries: 4, maxAgeMs: 365 * DAY_MS, buildBound: false }
};

export const chatStore = createLocalStore(indexedDbStore("polaris-chat"), CHAT_STORE_LIMITS, snapshotBuild);

/** The newest messages worth keeping, and none that has already expired. */
export function keptMessages(
    messages: readonly ChatMessageView[],
    now: number = Date.now()
): ChatMessageView[] {
    return messages
        .filter((message) => !message.expiresAt || Date.parse(message.expiresAt) > now)
        .slice(-CACHED_MESSAGES_PER_CHANNEL);
}

/** How many conversations this page keeps in memory for an instant switch. */
export const REMEMBERED_CHANNELS = 40;

/**
 * The newest window of the conversations opened on this page, held in memory
 * so going back to one draws it on the first frame - the local store is a
 * database read away, which is a frame of skeleton on every switch. Most
 * recently used last, and bounded: the oldest is let go of first. Only ever
 * what the local store would also keep (never a locked conversation), and gone
 * with the page.
 */
const remembered = new Map<string, ChatMessageView[]>();

function remember(channelId: string, messages: ChatMessageView[]): void {
    remembered.delete(channelId);
    remembered.set(channelId, messages);
    while (remembered.size > REMEMBERED_CHANNELS) {
        const oldest = remembered.keys().next().value;
        if (oldest === undefined) break;
        remembered.delete(oldest);
    }
}

/** What this page already holds of a conversation, without waiting on anything. */
export function cachedMessagesNow(channelId: string): ChatMessageView[] | null {
    const kept = remembered.get(channelId);
    if (!kept) return null;
    const fresh = keptMessages(kept);
    return fresh.length > 0 ? fresh : null;
}

export async function readCachedMessages(channelId: string): Promise<ChatMessageView[] | null> {
    const now = cachedMessagesNow(channelId);
    if (now) return now;
    const kept = await chatStore.read<ChatMessageView[]>("messages", channelId);
    return kept ? keptMessages(kept) : null;
}

export function writeCachedMessages(channelId: string, messages: readonly ChatMessageView[]): void {
    const kept = keptMessages(messages);
    remember(channelId, kept);
    void chatStore.write("messages", channelId, kept);
}

export function forgetCachedMessages(channelId: string): void {
    remembered.delete(channelId);
    void chatStore.forget("messages", channelId);
}

/** Forget everything this device kept of anybody's chat. */
export function dropChatStore(): Promise<void> {
    remembered.clear();
    return chatStore.clear();
}
