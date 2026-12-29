/**
 * The account's recently ended sessions, put together from what is already
 * stored: the audit log, the reasons kept for the sign-in page and the rows of
 * apps that were disconnected. Nothing is written and nothing is copied.
 *
 * Paged by each session's last activity, newest first. Every read is scoped to
 * the account and bounded by the window and the page.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { DEVICE_KINDS } from "@/lib/device-sessions/kinds";
import { parseSecondFactor, parseSignInMethod, type SignInRecord } from "@polaris/core";
import {
    ENDING_ACTION_NAMES,
    parseMetadata,
    sessionEnding,
    type SessionEnd
} from "@/lib/session-end";

/** How far back an ended session is still listed. */
export const RECENT_SESSION_DAYS = 30;

export const ENDED_PAGE_SIZE = 15;

/** The most entries one page reads; far above what a page of sessions has. */
const ENTRIES_MAX = 500;

export interface EndedSessionView {
    readonly id: string;
    /** The app's own name, for a disconnected app; else the browser and system
     *  recorded at sign-in, or null on a sign-in from before that was recorded. */
    readonly device: string | null;
    /** Two-letter country the sign-in came from, or null. */
    readonly country: string | null;
    /** Null when no sign-in of this session is in the log. */
    readonly signIn: SignInRecord | null;
    readonly startedAt: string;
    readonly endedAt: string | null;
    readonly lastActiveAt: string;
    readonly how: SessionEnd;
    /** How many log entries this session wrote. */
    readonly actions: number;
}

export interface EndedSessionPage {
    readonly items: EndedSessionView[];
    readonly next: string | null;
}

export interface EndedCursor {
    readonly at: Date;
    readonly id: string;
}

export function encodeEndedCursor(cursor: EndedCursor): string {
    return `${cursor.at.toISOString()}_${cursor.id}`;
}

export function decodeEndedCursor(value: string): EndedCursor | null {
    const [time, id] = value.split("_");
    const at = new Date(time ?? "");
    return id && /^[0-9a-f-]{36}$/i.test(id) && !Number.isNaN(at.getTime()) ? { at, id } : null;
}

/** Every session of the account that is still signed in, of any kind. */
async function liveSessionIds(userId: string, now: Date): Promise<string[]> {
    const [sessions, apps, extensions] = await Promise.all([
        prisma.session.findMany({
            where: { userId, expiresAt: { gt: now } },
            select: { id: true }
        }),
        prisma.apiKey.findMany({
            where: { userId, kind: { in: DEVICE_KINDS }, revokedAt: null },
            select: { id: true }
        }),
        prisma.extensionSession.findMany({
            where: { userId, revokedAt: null },
            select: { id: true }
        })
    ]);
    return [...sessions, ...apps, ...extensions].map((row) => row.id);
}

export async function listEndedSessions(
    userId: string,
    cursor: EndedCursor | null,
    now: Date = new Date()
): Promise<EndedSessionPage> {
    const since = new Date(now.getTime() - RECENT_SESSION_DAYS * 86_400_000);
    const live = await liveSessionIds(userId, now);
    const groups = await prisma.auditLog.groupBy({
        by: ["sessionId"],
        where: { actorId: userId, sessionId: { not: null, notIn: live }, at: { gte: since } },
        _max: { at: true },
        ...(cursor
            ? {
                  having: {
                      OR: [
                          { at: { _max: { lt: cursor.at } } },
                          { at: { _max: { equals: cursor.at } }, sessionId: { lt: cursor.id } }
                      ]
                  }
              }
            : {}),
        orderBy: [{ _max: { at: "desc" } }, { sessionId: "desc" }],
        take: ENDED_PAGE_SIZE + 1
    });
    const page = groups.slice(0, ENDED_PAGE_SIZE).flatMap((group) =>
        group.sessionId && group._max.at ? [{ id: group.sessionId, at: group._max.at }] : []
    );
    const ids = page.map((row) => row.id);
    if (ids.length === 0) return { items: [], next: null };

    const [totals, signIns, endings, stored, expired, apps, extensions] = await Promise.all([
        prisma.auditLog.groupBy({
            by: ["sessionId"],
            where: { actorId: userId, sessionId: { in: ids } },
            _count: { _all: true },
            _min: { at: true }
        }),
        prisma.auditLog.findMany({
            where: { actorId: userId, sessionId: { in: ids }, action: "account.signin" },
            select: { sessionId: true, at: true, metadata: true },
            orderBy: { at: "asc" },
            take: ENTRIES_MAX
        }),
        prisma.auditLog.findMany({
            where: {
                actorId: userId,
                at: { gte: since },
                action: { in: ENDING_ACTION_NAMES },
                OR: [
                    { sessionId: { in: ids } },
                    { targetId: { in: ids } },
                    // The ones that end several at once name no target.
                    {
                        action: {
                            in: ["account.session.revoked-others", "account.session.revoked-device"]
                        }
                    }
                ]
            },
            select: {
                action: true,
                at: true,
                targetType: true,
                targetId: true,
                sessionId: true,
                metadata: true
            },
            orderBy: { at: "desc" },
            take: ENTRIES_MAX
        }),
        prisma.endedSession.findMany({
            where: { userId, sessionId: { in: ids } },
            select: { sessionId: true, reason: true, endedAt: true }
        }),
        prisma.session.findMany({
            where: { userId, id: { in: ids } },
            select: { id: true, expiresAt: true }
        }),
        prisma.apiKey.findMany({
            where: { userId, id: { in: ids } },
            select: { id: true, name: true, revokedAt: true }
        }),
        prisma.extensionSession.findMany({
            where: { userId, id: { in: ids } },
            select: { id: true, name: true, revokedAt: true }
        })
    ]);

    const totalOf = new Map(totals.map((row) => [row.sessionId, row]));
    // The first sign-in of each: a move to another address writes a second one.
    const signInOf = new Map<string, (typeof signIns)[number]>();
    for (const entry of signIns) {
        if (entry.sessionId && !signInOf.has(entry.sessionId)) signInOf.set(entry.sessionId, entry);
    }
    const storedOf = new Map(stored.map((row) => [row.sessionId, row]));
    const expiredOf = new Map(expired.map((row) => [row.id, row.expiresAt]));
    const appOf = new Map([...apps, ...extensions].map((row) => [row.id, row]));

    const items = page.map(({ id, at }): EndedSessionView => {
        const entry = signInOf.get(id);
        const metadata = parseMetadata(entry?.metadata ?? null);
        const app = appOf.get(id);
        const ending = sessionEnding(id, endings, storedOf.get(id), expiredOf.get(id));
        const disconnectedAt = ending.how === "unknown" ? (app?.revokedAt ?? null) : null;
        const endedAt = disconnectedAt ?? ending.at;
        return {
            id,
            device: app?.name ?? asText(metadata.device),
            country: asText(metadata.country),
            signIn: entry
                ? {
                      method: parseSignInMethod(asText(metadata.method)),
                      secondFactor: parseSecondFactor(asText(metadata.secondFactor))
                  }
                : null,
            startedAt: (entry?.at ?? totalOf.get(id)?._min.at ?? at).toISOString(),
            endedAt: endedAt?.toISOString() ?? null,
            lastActiveAt: at.toISOString(),
            how: disconnectedAt ? "disconnected" : ending.how,
            actions: totalOf.get(id)?._count._all ?? 0
        };
    });

    const last = page.at(-1);
    return {
        items,
        next: groups.length > ENDED_PAGE_SIZE && last ? encodeEndedCursor(last) : null
    };
}

function asText(value: unknown): string | null {
    return typeof value === "string" && value ? value : null;
}
