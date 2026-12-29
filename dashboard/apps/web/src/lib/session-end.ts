/**
 * How a session that is no longer signed in came to an end, read from what is
 * already stored: the entries of the account's own log, the reason kept for the
 * sign-in page (lib/ended-sessions) and the expiry of a row still in the table.
 *
 * Pure, so every way out can be asserted without a database.
 */

export type SessionEnd =
    | "signedOut"
    | "revoked"
    | "revokedOthers"
    | "revokedDevice"
    | "expired"
    | "compromised"
    | "blocked"
    | "replaced"
    | "newDevice"
    | "banned"
    | "lockdown"
    | "denied"
    | "stale"
    | "disconnected"
    | "unknown";

/** The entries that end a session, and what each one says about how. */
const ENDING_ACTIONS: Readonly<Record<string, SessionEnd>> = {
    "account.session.signed-out": "signedOut",
    "account.session.revoked": "revoked",
    "account.session.revoked-others": "revokedOthers",
    "account.session.revoked-device": "revokedDevice",
    "account.session.expired": "expired",
    "account.session.compromised": "compromised",
    "account.signin.blocked": "blocked",
    "account.session.limit-ended": "replaced"
};

export const ENDING_ACTION_NAMES = Object.keys(ENDING_ACTIONS);

/** The stored ended reason (lib/ended-sessions) as this screen names it. */
const STORED_REASONS: Readonly<Record<string, SessionEnd>> = {
    banned: "banned",
    lockdown: "lockdown",
    expired: "expired",
    blocked: "blocked",
    compromised: "compromised",
    denied: "denied",
    replaced: "replaced",
    "new-device": "newDevice",
    stale: "stale"
};

export interface EndingEntry {
    readonly action: string;
    readonly at: Date;
    readonly targetType: string | null;
    readonly targetId: string | null;
    readonly sessionId: string | null;
    readonly metadata: string | null;
}

export function parseMetadata(metadata: string | null): Record<string, unknown> {
    if (!metadata) return {};
    try {
        const value: unknown = JSON.parse(metadata);
        return value && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : {};
    } catch {
        return {};
    }
}

/** The sessions one entry ended. A sign-out names its own, an ending from
 *  elsewhere names its target, and one that ends several lists them. */
export function endedBy(entry: EndingEntry): string[] {
    if (!Object.hasOwn(ENDING_ACTIONS, entry.action)) return [];
    const listed = parseMetadata(entry.metadata).sessions;
    if (Array.isArray(listed)) return listed.filter((id): id is string => typeof id === "string");
    if (entry.targetType !== "session") return [];
    const id = entry.targetId ?? entry.sessionId;
    return id ? [id] : [];
}

export interface SessionEnding {
    readonly how: SessionEnd;
    /** When it ended, or null when nothing recorded the moment. */
    readonly at: Date | null;
}

/**
 * How one session ended. The log wins, being the lasting record; then the reason
 * kept for its browser, then a row whose time ran out. Nothing else is guessed.
 */
export function sessionEnding(
    sessionId: string,
    entries: readonly EndingEntry[],
    stored: { reason: string; endedAt: Date } | undefined,
    expiredAt: Date | undefined
): SessionEnding {
    let latest: EndingEntry | undefined;
    for (const entry of entries) {
        if ((!latest || entry.at > latest.at) && endedBy(entry).includes(sessionId)) latest = entry;
    }
    if (latest) return { how: ENDING_ACTIONS[latest.action]!, at: latest.at };
    const reason = stored && STORED_REASONS[stored.reason];
    if (stored && reason) return { how: reason, at: stored.endedAt };
    if (expiredAt) return { how: "expired", at: expiredAt };
    return { how: "unknown", at: null };
}
