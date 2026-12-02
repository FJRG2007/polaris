/**
 * Sticky conversations: a thread, or a conversation on the compatible API,
 * stays on the model that last answered it for a while (the routing's
 * `stickyMinutes`, 30 by default), so a routed conversation does not hop from
 * model to model between turns. It moves on only when that model fails - the
 * router walks on as it always does - and then the conversation sticks to the
 * one that answered instead.
 *
 * When the model does change between turns, the new one is told it is taking
 * over (`handoffNote`): without it a model reads another model's answers as
 * its own and contradicts them, or starts over.
 *
 * Remembered in memory, bounded and least-recently-used first out; a chat
 * thread that is not in memory - after a restart, or on another process - is
 * read from the last answer recorded for it (`PolarUsage`, one indexed read).
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { prisma } from "@polaris/db";

/** The model a conversation is on. */
export interface StickyModel {
    provider: string;
    model: string;
    /** When it last answered, ms since the epoch. */
    at: number;
}

/** Most conversations remembered in memory. */
export const STICKY_MOST = 20_000;
/** How long the model that last answered is worth a handoff note. */
export const HANDOFF_WINDOW_MS = 24 * 3_600_000;
/** Longest conversation id taken from a header. */
const SESSION_ID_MOST = 128;

const memory = new Map<string, StickyModel>();

const keyOf = (userId: string, conversation: string) => `${userId}\u0000${conversation}`;

/** A chat thread as a conversation key. */
export function threadConversation(threadId: string): string {
    return `thread:${threadId}`;
}

const THREAD = /^thread:([0-9a-f-]{36})$/i;

/** Remember that `model` answered a conversation now. Never throws. */
export function noteSticky(userId: string, conversation: string, model: Omit<StickyModel, "at">, now = Date.now()): void {
    const key = keyOf(userId, conversation);
    memory.delete(key);
    if (memory.size >= STICKY_MOST) {
        const oldest = memory.keys().next().value;
        if (oldest !== undefined) memory.delete(oldest);
    }
    memory.set(key, { provider: model.provider, model: model.model, at: now });
}

/**
 * The model that last answered a conversation within `withinMs`, or null.
 * Memory first; a chat thread falls back to its last recorded answer, read
 * with its owner named.
 */
export async function lastAnswerer(
    userId: string,
    conversation: string,
    withinMs: number,
    now = Date.now()
): Promise<StickyModel | null> {
    if (withinMs <= 0) return null;
    const held = memory.get(keyOf(userId, conversation));
    if (held) return now - held.at <= withinMs ? held : null;
    const thread = THREAD.exec(conversation)?.[1];
    if (!thread) return null;
    try {
        const row = await prisma.polarUsage.findFirst({
            where: { userId, threadId: thread, createdAt: { gte: new Date(now - withinMs) } },
            orderBy: { createdAt: "desc" },
            select: { provider: true, model: true, createdAt: true }
        });
        if (!row) return null;
        const found = { provider: row.provider, model: row.model, at: row.createdAt.getTime() };
        noteSticky(userId, conversation, found, found.at);
        return found;
    } catch (error) {
        console.error("polar: the last answer of a thread was not read", error instanceof Error ? error.message : error);
        return null;
    }
}

/** Whether a model is still within its sticky window. Pure. */
export function stillSticky(model: StickyModel | null, minutes: number, now = Date.now()): model is StickyModel {
    return !!model && minutes > 0 && now - model.at <= minutes * 60_000;
}

/**
 * A conversation's key on the compatible API: the id a client sends in
 * `X-Polar-Session` (or `X-Session-Id`, `X-Conversation-Id`), else a hash of
 * how the conversation began - its system prompt and first user message -
 * which stays the same on every later turn of it. Null when there is nothing
 * to tell it by.
 */
export function apiConversation(
    headers: Headers | undefined,
    messages: ReadonlyArray<{ role: string; content: unknown }>
): string | null {
    for (const name of ["x-polar-session", "x-session-id", "x-conversation-id"]) {
        const value = headers?.get(name)?.trim();
        if (value) return `api:h:${createHash("sha256").update(value.slice(0, SESSION_ID_MOST)).digest("hex").slice(0, 32)}`;
    }
    const system = messages.find((message) => message.role === "system");
    const first = messages.find((message) => message.role === "user");
    if (!first) return null;
    const text = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value ?? "")).slice(0, 4_000);
    const digest = createHash("sha256")
        .update(text(system?.content))
        .update("\u0000")
        .update(text(first.content))
        .digest("hex");
    return `api:${digest.slice(0, 32)}`;
}

/**
 * The note a model is given when it takes over a conversation another model
 * was answering. Addressed to the model, not shown to anyone. Pure.
 */
export function handoffNote(from: { provider: string; model: string }): string {
    return [
        `Handoff: until now this conversation was answered by another model (${from.provider}/${from.model}).`,
        "You are continuing it. Treat the earlier assistant turns as already said: keep their decisions,",
        "facts, names and open tasks, do not repeat or contradict them without reason, and pick up where",
        "the last turn left off."
    ].join(" ");
}

/** Forget every conversation. For tests. */
export function resetSticky(): void {
    memory.clear();
}

/** How many conversations are remembered. For tests. */
export function stickySize(): number {
    return memory.size;
}
