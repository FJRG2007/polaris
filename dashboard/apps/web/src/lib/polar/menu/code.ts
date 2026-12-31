/**
 * A Code message with what its "@" points at written under it, since a
 * session's agent is handed words and nothing else.
 *
 * Server-only.
 */

import type { SessionUser } from "@/lib/session";
import { mentionsSchema } from "@/lib/polar/menu/mentions";
import { refusalSentence } from "@/lib/polar/menu/refusal";

/** What a session takes in one prompt, with room for the headings. */
const PROMPT_ROOM = 19_000;

/** The body without its `mentions`, their context added to `body[key]`. */
export async function withCodeMentions(
    user: SessionUser,
    body: unknown,
    key: "text" | "prompt"
): Promise<{ body: unknown } | { error: string }> {
    if (!body || typeof body !== "object" || !("mentions" in body)) return { body };
    const { mentions: raw, ...rest } = body as Record<string, unknown>;
    const mentions = mentionsSchema.safeParse(raw);
    if (!mentions.success) return { error: await refusalSentence("failed", "@") };
    if (mentions.data.length === 0) return { body: rest };
    const typed = typeof rest[key] === "string" ? (rest[key] as string) : "";
    // Loaded only for a message that points at something.
    const { resolveMentions } = await import("@/lib/polar/menu/resolve");
    const resolved = await resolveMentions(user, mentions.data, {
        budget: Math.max(0, PROMPT_ROOM - typed.length),
        surface: "session"
    });
    if (!resolved.ok) return { error: await refusalSentence(resolved.code, resolved.label) };
    const text = `${typed}\n\n${resolved.block}`;
    if (text.length > 20_000) return { error: await refusalSentence("failed", "@") };
    return { body: { ...rest, [key]: text } };
}
