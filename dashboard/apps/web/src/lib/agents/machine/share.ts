/**
 * Links to one port of a session's preview that its owner hands to somebody
 * else (`/api/agents/shared/<token>/`). The token is the share's id and a
 * random secret; only the secret's hash is stored, so a link is readable once,
 * when it is made.
 *
 * A link opens while it is unexpired and not revoked, sharing is on, and its
 * maker still exists, still may run agents and still owns the running session.
 *
 * Server-only.
 */

import { machineDb } from "./db";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { loadEnv } from "@polaris/config";
import { sharedPreviewsOn } from "./settings";
import { userHasPermission } from "@polaris/auth";
import { sessionPreviewPorts } from "../session-preview";
import { BROWSER_STREAM_PORT } from "../session-browser-protocol";
import { hashToken, tokenMatchesHash } from "@polaris/core/tokens";
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { hashLinkPassword, verifyLinkPassword } from "@polaris/core/link-password";

export const SHARE_ROOT = "/api/agents/shared";
export const SHARE_PASSWORD_MIN = 6;
export const SHARE_PASSWORD_MAX = 128;
export const SHARES_PER_SESSION = 10;
/** The grant of a link with no password. */
export const OPEN_GRANT = "open";
const UNLOCK_MS = 12 * 60 * 60_000;

const TOKEN = /^([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/;

export interface ShareView {
    readonly id: string;
    readonly port: number;
    readonly password: boolean;
    readonly expiresAt: string | null;
}

export interface OpenShare {
    readonly id: string;
    readonly sessionId: string;
    readonly port: number;
    readonly passwordHash: string | null;
}

export type ShareRefusal = "shareOff" | "sharePort" | "shareFull";

const live = (now: Date) => ({ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });

export async function listShares(sessionId: string, now = new Date()): Promise<ShareView[]> {
    const table = machineDb().agentPreviewShare;
    if (!table) return [];
    const rows = await table.findMany({
        where: { sessionId, ...live(now) },
        select: { id: true, port: true, passwordHash: true, expiresAt: true },
        orderBy: { createdAt: "desc" },
        take: SHARES_PER_SESSION
    });
    return rows.map((row) => ({
        id: row.id,
        port: row.port,
        password: row.passwordHash !== null,
        expiresAt: row.expiresAt?.toISOString() ?? null
    }));
}

/** The caller has already been found to be the session's starter. `hours` 0 is
 *  until the owner stops it. */
export async function createShare(
    userId: string,
    sessionId: string,
    input: { port: number; hours: number; password: string },
    now = new Date()
): Promise<{ refusal: ShareRefusal } | { path: string }> {
    if (!(await sharedPreviewsOn())) return { refusal: "shareOff" };
    // Only something listening in the session's own machine, never the browser
    // Polaris drives in it.
    const ports = await sessionPreviewPorts(sessionId);
    if (ports.kind !== "ports" || input.port === BROWSER_STREAM_PORT || !ports.open.includes(input.port))
        return { refusal: "sharePort" };
    const table = machineDb().agentPreviewShare;
    if ((await table.count({ where: { sessionId, ...live(now) } })) >= SHARES_PER_SESSION)
        return { refusal: "shareFull" };
    const id = randomUUID();
    const secret = randomBytes(32).toString("base64url");
    await table.create({
        data: {
            id,
            sessionId,
            ownerId: userId,
            port: input.port,
            tokenHash: hashToken(secret),
            passwordHash: input.password ? await hashLinkPassword(input.password) : null,
            expiresAt: input.hours ? new Date(now.getTime() + input.hours * 60 * 60_000) : null
        }
    });
    return { path: `${SHARE_ROOT}/${id.replaceAll("-", "")}.${secret}/` };
}

/** False when it is not this person's link on this session. */
export async function revokeShare(userId: string, sessionId: string, shareId: string): Promise<boolean> {
    const { count } = await machineDb().agentPreviewShare.deleteMany({
        where: { id: shareId, sessionId, ownerId: userId }
    });
    return count > 0;
}

async function ownerMayShare(ownerId: string, sessionId: string, now: Date): Promise<boolean> {
    const [owner, session] = await Promise.all([
        prisma.user.findUnique({
            where: { id: ownerId },
            select: { isAdmin: true, bannedAt: true, bannedUntil: true, disabledAt: true }
        }),
        prisma.agentSession.findUnique({ where: { id: sessionId }, select: { startedById: true, state: true } })
    ]);
    if (!owner || !session || session.startedById !== ownerId) return false;
    if (core.isSessionOver(session.state as core.AgentSessionState)) return false;
    // A ban with an end is over once that has passed.
    const banned = owner.bannedUntil ? owner.bannedUntil > now : owner.bannedAt !== null;
    if (banned || owner.disabledAt) return false;
    return owner.isAdmin || (await userHasPermission(ownerId, "agents.manage"));
}

/** The link a token names, while it opens anything; null says no more than that. */
export async function openShare(token: string, now = new Date()): Promise<OpenShare | null> {
    const match = TOKEN.exec(token);
    const table = machineDb().agentPreviewShare;
    if (!match || !table) return null;
    const id = match[1]!.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
    const row = await table.findUnique({ where: { id } });
    if (!row || !tokenMatchesHash(match[2]!, row.tokenHash)) return null;
    if (row.expiresAt && row.expiresAt <= now) return null;
    if (row.port === BROWSER_STREAM_PORT || !(await sharedPreviewsOn())) return null;
    if (!(await ownerMayShare(row.ownerId, row.sessionId, now))) return null;
    return { id: row.id, sessionId: row.sessionId, port: row.port, passwordHash: row.passwordHash };
}

function unlockSignature(share: OpenShare, until: number): string {
    return createHmac("sha256", loadEnv().POLARIS_AUTH_SECRET)
        .update(`agent-share:${share.id}:${share.passwordHash}:${until}`)
        .digest("base64url");
}

/**
 * The path segment that stands for a typed password. It is in the address and
 * not a cookie because the shared page runs in an opaque origin, whose own
 * requests carry no cookie.
 */
export function unlockGrant(share: OpenShare, now = Date.now()): string {
    const until = now + UNLOCK_MS;
    return `u.${until}.${unlockSignature(share, until)}`;
}

export function grantOpens(share: OpenShare, grant: string, now = Date.now()): boolean {
    if (!share.passwordHash) return grant === OPEN_GRANT;
    const match = /^u\.(\d{1,16})\.([A-Za-z0-9_-]{43})$/.exec(grant);
    if (!match || Number(match[1]) <= now) return false;
    const expected = Buffer.from(unlockSignature(share, Number(match[1])), "utf8");
    const given = Buffer.from(match[2]!, "utf8");
    return expected.length === given.length && timingSafeEqual(expected, given);
}

export async function sharePasswordMatches(share: OpenShare, password: string): Promise<boolean> {
    if (!share.passwordHash || password.length > SHARE_PASSWORD_MAX) return false;
    return verifyLinkPassword(password, share.passwordHash);
}

export async function sweepShares(now = new Date()): Promise<void> {
    await machineDb().agentPreviewShare?.deleteMany({ where: { expiresAt: { lte: now } } });
}
