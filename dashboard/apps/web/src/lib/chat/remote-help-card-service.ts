/**
 * What a remote support card reads and is sent from: the session row, and the
 * handle only this server can make. Server-only.
 */

import { prisma } from "@polaris/db";
import { timingSafeEqual } from "node:crypto";
import { supportHelpPage } from "@/lib/apps/app-integrations";
import { hashSupportRendezvous } from "@/lib/remote-support/ticket";
import { remoteHelpState, type RemoteHelpCardView } from "./remote-help-card";

/** The same value an invite link carries for this session (lib/support.ts in Remote desktops). */
function handleFor(sessionId: string): string {
    return `${sessionId}.${hashSupportRendezvous(`invite:${sessionId}`)}`;
}

const select = {
    endedAt: true,
    helperId: true,
    hostUserId: true,
    code: {
        select: {
            issuerId: true,
            issuerRole: true,
            expiresAt: true,
            consumedAt: true,
            revokedAt: true
        }
    }
} as const;

/** The handle of a code this person made and nobody has taken yet, or null. */
export async function shareableSupportCode(
    userId: string,
    sessionId: string,
    now = new Date()
): Promise<{ handle: string; issuer: "host" | "viewer" } | null> {
    const session = await prisma.supportSession.findUnique({ where: { id: sessionId }, select });
    if (!session?.code || session.code.issuerId !== userId) return null;
    if (remoteHelpState(session, now) !== "waiting") return null;
    return {
        handle: handleFor(sessionId),
        issuer: session.code.issuerRole === "host" ? "host" : "viewer"
    };
}

/** What the card shows, or null for a handle this server did not make. */
export async function readRemoteHelp(
    userId: string,
    handle: string,
    now = new Date()
): Promise<RemoteHelpCardView | null> {
    const sessionId = handle.split(".")[0] ?? "";
    const given = Buffer.from(handle);
    const expected = Buffer.from(handleFor(sessionId));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const session = await prisma.supportSession.findUnique({ where: { id: sessionId }, select });
    if (!session) return null;
    // A dead code's row is dropped when its digits are reused: the ends still say who made it.
    const role = session.code?.issuerRole ?? (session.helperId ? "viewer" : "host");
    const issuer = role === "host" ? "host" : "viewer";
    const issuerId =
        session.code?.issuerId ?? (issuer === "viewer" ? session.helperId : session.hostUserId);
    const person = issuerId
        ? await prisma.user.findUnique({ where: { id: issuerId }, select: { name: true } })
        : null;
    return {
        state: remoteHelpState(session, now),
        issuer,
        name: person?.name ?? "",
        mine: issuerId === userId,
        helpPage: supportHelpPage()
    };
}
