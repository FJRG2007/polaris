/**
 * What the remote-support relay (`support-relay.mjs`) asks the web app: may this
 * socket in, what happened on a session, and which live sessions have ended
 * meanwhile. Every answer is read from the database at the moment it is asked,
 * so a session ended from a screen, an account banned or the instance switch
 * turned off reaches the relay on its next question.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { endedTerminalAccounts } from "@/lib/terminal-sessions";
import { readSupportTicket, spendSupportTicket } from "./ticket";
import {
    isSupportGuestId,
    type SupportEndReason,
    type SupportMode,
    type SupportRole
} from "@polaris/core/support-protocol";

/** A session is live in these; any other outcome is final. */
export const SUPPORT_LIVE_OUTCOMES = ["waiting", "joined", "connected"] as const;

/**
 * The longest a session may be joined for after it began. One the relay never
 * reported the end of (a restart mid-session) stops being joinable here rather
 * than staying open for good.
 */
export const SUPPORT_SESSION_MAX_MS = 12 * 60 * 60_000;

export interface SupportAdmission {
    readonly sessionId: string;
    readonly role: SupportRole;
    readonly userId: string;
}

/**
 * Let one socket in on its ticket: signed, unexpired, for the role it dialed
 * as, never used before, for a session that is still live and for an account
 * that is one of its two people and still in good standing. Null otherwise,
 * without saying which, since the relay only closes the socket either way.
 */
export async function admitSupportSocket(
    input: { readonly token: string; readonly role: SupportRole },
    now = new Date()
): Promise<SupportAdmission | null> {
    const secret = process.env.POLARIS_AUTH_SECRET ?? "";
    if (!secret) return null;
    const claims = readSupportTicket(input.token, secret, now.getTime());
    if (!claims || claims.role !== input.role) return null;
    if (!(await spendSupportTicket(claims))) return null;
    const session = await prisma.supportSession.findUnique({
        where: { id: claims.sid },
        select: {
            helperId: true,
            hostUserId: true,
            outcome: true,
            endedAt: true,
            createdAt: true,
            endsAt: true,
            code: { select: { expiresAt: true, consumedAt: true, revokedAt: true } }
        }
    });
    if (
        !session ||
        session.endedAt ||
        (session.endsAt && session.endsAt <= now) ||
        !(SUPPORT_LIVE_OUTCOMES as readonly string[]).includes(session.outcome)
    )
        return null;
    const participant = input.role === "viewer" ? session.helperId : session.hostUserId;
    if (participant !== claims.uid) return null;
    const code = session.code;
    const stale = session.createdAt.getTime() < now.getTime() - SUPPORT_SESSION_MAX_MS;
    if (stale || (code && !code.consumedAt && (code.revokedAt || code.expiresAt <= now))) {
        await prisma.supportSession.updateMany({
            where: { id: claims.sid, endedAt: null },
            data: { outcome: "expired", reason: "expired", endedAt: now }
        });
        return null;
    }
    // A guest has no account to be banned: the session row is their whole standing.
    const guest = input.role === "host" && isSupportGuestId(claims.uid);
    if (!guest && (await endedTerminalAccounts([claims.uid])).length > 0) return null;
    await prisma.supportSession.updateMany({
        where: { id: claims.sid, endedAt: null },
        data:
            input.role === "host"
                ? { hostJoinedAt: now, lastSeenAt: now }
                : { viewerJoinedAt: now, lastSeenAt: now }
    });
    return { sessionId: claims.sid, role: input.role, userId: claims.uid };
}

export type SupportEvent =
    | { readonly event: "paired"; readonly sessionId: string; readonly hostName?: string | null }
    | {
          readonly event: "consent";
          readonly sessionId: string;
          readonly decision: "allow" | "deny";
          readonly mode: SupportMode;
      }
    | {
          readonly event: "alive";
          readonly sessionId: string;
          readonly bytesIn: number;
          readonly bytesOut: number;
      }
    | {
          readonly event: "ended";
          readonly sessionId: string;
          readonly reason: SupportEndReason;
          readonly bytesIn: number;
          readonly bytesOut: number;
      };

async function audit(
    sessionId: string,
    action: string,
    metadata: Record<string, unknown>
): Promise<void> {
    const row = await prisma.supportSession.findUnique({
        where: { id: sessionId },
        select: { helperId: true, hostUserId: true, orgId: true }
    });
    if (!row) return;
    const actorId = row.helperId ?? row.hostUserId;
    if (!actorId) return;
    await recordAudit({
        actorId,
        action,
        targetType: "SupportSession",
        targetId: sessionId,
        metadata: { ...metadata, hostUserId: row.hostUserId },
        orgId: row.orgId ?? undefined
    });
}

/** Record what the relay saw. A session already over is never reopened by a late event. */
export async function recordSupportEvent(input: SupportEvent, now = new Date()): Promise<void> {
    const live = { id: input.sessionId, endedAt: null };
    if (input.event === "paired") {
        // Both ends are on the relay: the code has done its job and is spent.
        await prisma.supportCode.updateMany({
            where: { sessionId: input.sessionId, consumedAt: null },
            data: { consumedAt: now }
        });
        await prisma.supportSession.updateMany({
            where: { ...live, outcome: "waiting" },
            data: {
                outcome: "joined",
                lastSeenAt: now,
                ...(input.hostName ? { hostName: input.hostName } : {})
            }
        });
        return;
    }
    if (input.event === "consent") {
        if (input.decision === "allow") {
            const changed = await prisma.supportSession.updateMany({
                where: { ...live, outcome: { in: ["waiting", "joined"] } },
                data: { outcome: "connected", connectedAt: now, lastSeenAt: now, mode: input.mode }
            });
            if (changed.count > 0)
                await audit(input.sessionId, "remote-desktops.support.allowed", {
                    mode: input.mode
                });
        } else {
            const changed = await prisma.supportSession.updateMany({
                where: live,
                data: { outcome: "denied", reason: "denied", endedAt: now, lastSeenAt: now }
            });
            if (changed.count > 0)
                await audit(input.sessionId, "remote-desktops.support.denied", {});
        }
        return;
    }
    const bytes = { bytesIn: BigInt(input.bytesIn), bytesOut: BigInt(input.bytesOut) };
    if (input.event === "alive") {
        await prisma.supportSession.updateMany({
            where: live,
            data: { lastSeenAt: now, ...bytes }
        });
        return;
    }
    const changed = await prisma.supportSession.updateMany({
        where: live,
        data: { outcome: "ended", reason: input.reason, endedAt: now, lastSeenAt: now, ...bytes }
    });
    if (changed.count > 0)
        await audit(input.sessionId, "remote-desktops.support.ended", {
            reason: input.reason,
            bytesIn: input.bytesIn,
            bytesOut: input.bytesOut
        });
}

/**
 * Of the sessions the relay holds, the ones that must close: ended or gone
 * here (stopped from a screen, the switch turned off), or with an account on
 * either end that was banned or removed since.
 */
export async function endedSupportSessions(
    held: ReadonlyArray<{ readonly sessionId: string; readonly userIds: readonly string[] }>,
    now = new Date()
): Promise<string[]> {
    if (held.length === 0) return [];
    const ids = [...new Set(held.map((entry) => entry.sessionId))];
    // An unattended session past the time its computer's policy allows is over.
    await prisma.supportSession.updateMany({
        where: { id: { in: ids }, endedAt: null, endsAt: { lte: now } },
        data: { outcome: "ended", reason: "expired", endedAt: now }
    });
    const rows = await prisma.supportSession.findMany({
        where: { id: { in: ids }, endedAt: null },
        select: { id: true }
    });
    const live = new Set(rows.map((row) => row.id));
    const accounts = held.flatMap((entry) => entry.userIds).filter((id) => !isSupportGuestId(id));
    const banned = new Set(await endedTerminalAccounts([...new Set(accounts)]));
    return held
        .filter(
            (entry) =>
                !live.has(entry.sessionId) || entry.userIds.some((userId) => banned.has(userId))
        )
        .map((entry) => entry.sessionId);
}
