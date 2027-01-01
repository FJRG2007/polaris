/**
 * What an "@" (or a connector's prompt or tool picked from "/") puts into a
 * message: a reference and the words that stand for it in the box. The browser
 * only ever carries references; the server resolves and authorizes each one
 * again when the message is sent (`resolve.ts`).
 */

import { z } from "zod";

/** Most references one message carries. */
export const MENTIONS_MOST = 12;

const uuid = z.string().uuid();
const path = z.string().min(1).max(2000);

export const mentionRefSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("drive"),
        connectionId: uuid,
        path,
        dir: z.boolean().default(false)
    }),
    z.object({
        kind: z.literal("session-file"),
        sessionId: uuid,
        path,
        dir: z.boolean().default(false)
    }),
    z.object({
        kind: z.literal("repo-file"),
        repository: z.string().min(3).max(300),
        branch: z.string().max(250).default(""),
        path,
        dir: z.boolean().default(false)
    }),
    z.object({ kind: z.literal("thread"), id: uuid }),
    z.object({ kind: z.literal("session"), id: uuid }),
    z.object({ kind: z.literal("project"), id: uuid }),
    z.object({ kind: z.literal("agent"), id: uuid }),
    z.object({ kind: z.literal("person"), id: uuid }),
    z.object({ kind: z.literal("knowledge"), id: uuid }),
    /** One of the person's computers, and the app on it; "" is the computer. */
    z.object({ kind: z.literal("computer"), id: uuid, app: z.string().max(200).default("") }),
    z.object({ kind: z.literal("resource"), connectorId: uuid, uri: z.string().min(1).max(2000) }),
    z.object({
        kind: z.literal("prompt"),
        connectorId: uuid,
        name: z.string().min(1).max(200),
        args: z.record(z.string().max(200), z.string().max(4000)).default({})
    }),
    z.object({ kind: z.literal("tool"), connectorId: uuid, name: z.string().min(1).max(200) })
]);
export type MentionRef = z.infer<typeof mentionRefSchema>;
export type MentionKind = MentionRef["kind"];

export const mentionSchema = z.object({ label: z.string().min(1).max(160), ref: mentionRefSchema });
export type Mention = z.infer<typeof mentionSchema>;
export const mentionsSchema = z.array(mentionSchema).max(MENTIONS_MOST);

/** The words that stand for a mention in the box. */
export function mentionToken(mention: Mention): string {
    return `${mention.ref.kind === "prompt" ? "/" : "@"}${mention.label}`;
}

export function mentionLabel(name: string): string {
    return (
        name
            .replace(/[\s@`]+/g, " ")
            .trim()
            .slice(0, 80) || "item"
    );
}

export interface MentionSpan {
    readonly mention: Mention;
    readonly start: number;
    readonly end: number;
}

/** Where each mention's token sits in the text; one not there is not sent. */
export function mentionSpans(text: string, mentions: readonly Mention[]): MentionSpan[] {
    const taken: MentionSpan[] = [];
    // Longest first, so "@notes" never claims part of "@notes (2)".
    for (const mention of [...mentions].sort((a, b) => b.label.length - a.label.length)) {
        const token = mentionToken(mention);
        for (let at = text.indexOf(token); at >= 0; at = text.indexOf(token, at + 1)) {
            const end = at + token.length;
            if (taken.some((span) => at < span.end && end > span.start)) continue;
            taken.push({ mention, start: at, end });
            break;
        }
    }
    return taken.sort((a, b) => a.start - b.start);
}

export function activeMentions(text: string, mentions: readonly Mention[]): Mention[] {
    return mentionSpans(text, mentions).map((span) => span.mention);
}

/** Adds one, under a label no other reference already holds. */
export function addMention(
    held: readonly Mention[],
    ref: MentionRef,
    name: string
): { mentions: Mention[]; mention: Mention } {
    const same = held.find((one) => JSON.stringify(one.ref) === JSON.stringify(ref));
    if (same) return { mentions: [...held], mention: same };
    const base = mentionLabel(name);
    let label = base;
    for (let n = 2; held.some((one) => one.label === label); n++) label = `${base} (${n})`;
    const mention = { label, ref };
    return { mentions: [...held, mention], mention };
}

/** Takes a mention's token out of the text, with the space after it. */
export function removeToken(text: string, start: number, end: number): string {
    return text.slice(0, start) + text.slice(text[end] === " " ? end + 1 : end);
}
