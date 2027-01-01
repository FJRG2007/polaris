/**
 * When an idle session's conversation is worth compacting on its own. Pure.
 *
 * Only a long one, only after it has sat a few minutes (so nobody is reading
 * the answer and about to reply), and not after an hour: by then the provider
 * no longer holds the conversation cached and compacting pays for reading it
 * all again. Once per message from the person, so it never repeats by itself.
 */

/** The conversation length, in tokens, from which it is worth it. */
export const COMPACT_FROM_TOKENS = 150_000;
export const COMPACT_IDLE_FROM_MS = 5 * 60_000;
export const COMPACT_IDLE_TO_MS = 55 * 60_000;

/** Each tool's own command, by its id (`AGENT_CLIS`). One not listed has none. */
export const COMPACT_COMMANDS: Readonly<Record<string, string>> = {
    claude: "/compact",
    codex: "/compact",
    opencode: "/compact",
    gemini: "/compress",
    "polaris-native": "/compact"
};

export function dueForCompaction(session: {
    readonly state: string;
    readonly cli: string;
    readonly contextTokens: number | null;
    readonly lastEventAt: Date | null;
    readonly lastUserAt: Date | null;
    readonly compactedAt: Date | null;
    readonly now: Date;
}): boolean {
    if (session.state !== "idle" || !COMPACT_COMMANDS[session.cli]) return false;
    if ((session.contextTokens ?? 0) < COMPACT_FROM_TOKENS || !session.lastEventAt) return false;
    const idle = session.now.getTime() - session.lastEventAt.getTime();
    if (idle < COMPACT_IDLE_FROM_MS || idle > COMPACT_IDLE_TO_MS) return false;
    if (!session.compactedAt) return true;
    return session.lastUserAt !== null && session.lastUserAt > session.compactedAt;
}
