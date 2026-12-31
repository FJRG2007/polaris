/**
 * A chat turn's references. The newest message's are read and authorized here
 * and the text they stand for is kept in that message's metadata, written only
 * by the server: whatever a request says is there is thrown away, and earlier
 * messages get back what was stored for them.
 *
 * Server-only.
 */

import type { UIMessage } from "ai";
import { prisma } from "@polaris/db";
import type { SessionUser } from "@/lib/session";
import type { AgentView } from "@/lib/polar/agents/shared";
import { mentionsSchema } from "@/lib/polar/menu/mentions";
import type { MentionRefusal } from "@/lib/polar/menu/resolve";

interface Kept {
    mentionContext?: unknown;
    mentionTools?: unknown;
}

export type ChatMentions =
    | { ok: true; messages: UIMessage[]; tools: string[]; agents: AgentView[] }
    | { ok: false; code: MentionRefusal; label: string };

function metaOf(message: UIMessage): Record<string, unknown> {
    return (message.metadata as Record<string, unknown> | undefined) ?? {};
}

export async function chatMentions(
    user: SessionUser,
    threadId: string,
    messages: UIMessage[]
): Promise<ChatMentions> {
    const pointed = messages.filter((message) => {
        const meta = metaOf(message);
        return (
            message.role === "user" &&
            (meta.mentions !== undefined ||
                meta.mentionContext !== undefined ||
                meta.mentionTools !== undefined)
        );
    });
    if (pointed.length === 0) return { ok: true, messages, tools: [], agents: [] };

    const stored = await prisma.polarMessage.findMany({
        where: {
            threadId,
            thread: { userId: user.id },
            id: { in: pointed.map((message) => message.id) }
        },
        select: { id: true, metadata: true }
    });
    const kept = new Map(stored.map((row) => [row.id, (row.metadata ?? {}) as Kept]));

    const newest = [...messages].reverse().find((message) => message.role === "user");
    // An answered approval sends the same question again: its text was read
    // when it was asked.
    const asking = newest !== undefined && newest === messages.at(-1);
    let tools: string[] = [];
    let agents: AgentView[] = [];
    let context = "";
    if (asking && metaOf(newest).mentions !== undefined) {
        const asked = mentionsSchema.safeParse(metaOf(newest).mentions);
        if (!asked.success) return { ok: false, code: "failed", label: "@" };
        if (asked.data.length > 0) {
            // Loaded only for a message that points at something.
            const { resolveMentions } = await import("@/lib/polar/menu/resolve");
            const resolved = await resolveMentions(user, asked.data);
            if (!resolved.ok) return resolved;
            context = resolved.block;
            tools = resolved.tools;
            agents = resolved.agents;
        }
    }

    const next = messages.map((message) => {
        if (!pointed.includes(message)) return message;
        const { mentionContext: _sent, mentionTools: _also, ...meta } = metaOf(message);
        const before = kept.get(message.id);
        const fresh = asking && message === newest;
        const text = fresh ? context : before?.mentionContext;
        const named = fresh ? tools : before?.mentionTools;
        return {
            ...message,
            metadata: {
                ...meta,
                ...(typeof text === "string" && text ? { mentionContext: text } : {}),
                ...(Array.isArray(named) && named.length > 0 ? { mentionTools: named } : {})
            }
        };
    });
    if (!asking && newest) {
        const named = kept.get(newest.id)?.mentionTools;
        if (Array.isArray(named)) tools = named.filter((n): n is string => typeof n === "string");
    }
    return { ok: true, messages: next, tools, agents };
}

/** The messages as the model reads them: each with what it pointed at. */
export function withMentionNotes<T extends UIMessage>(messages: readonly T[]): T[] {
    return messages.map((message) => {
        const text = (message.metadata as Kept | undefined)?.mentionContext;
        if (message.role !== "user" || typeof text !== "string" || !text) return message;
        return { ...message, parts: [...message.parts, { type: "text" as const, text }] };
    });
}
