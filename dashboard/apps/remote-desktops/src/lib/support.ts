/**
 * Remote support's server side (docs/remote-support-plan.md, phase 1): issuing
 * and redeeming one-time codes, the tickets each end dials the relay with, and
 * the instance switch.
 *
 * Who may do what:
 * - Asking for help (the helped computer shows or types the code) needs
 *   `remote-desktops.use`, which the action gate checks.
 * - Giving help (the viewer's end) needs `remote-desktops.help`, which every
 *   role holding `use` or `manage` already reaches (`grantedBy`).
 * - The switch is an administrator's; off ends every live session.
 * - An administrator looking at Polaris as somebody else cannot do either:
 *   that would open a computer in another person's name.
 *
 * Only the code's four rendezvous digits ever reach this server, as a keyed
 * hash; the five secret digits stay on the two computers (support-protocol).
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { own } from "./own-permission";
import { currentShelf } from "./access";
import { host } from "@polaris/app-host";
import { RemoteRefusal } from "./outcome";
import {
    randomDigits,
    newSupportGuestId,
    SUPPORT_CODE_LIMITS,
    type SupportRole
} from "@polaris/core/support-protocol";
import {
    SUPPORT_LIMITS,
    SUPPORT_SWITCH_KEY,
    SUPPORT_SWITCH_OFF,
    type GuestSupportSession,
    type SupportInviteInfo,
    type IssuedSupportCode,
    type RedeemedSupportCode,
    type SupportTicket
} from "../model/support";

type SessionUser = Awaited<ReturnType<typeof host.session.requireUser>>;

/** Whether remote support is on for this Polaris. On unless an administrator turned it off. */
export async function supportEnabled(): Promise<boolean> {
    const value = await host.settingStore.getSetting(SUPPORT_SWITCH_KEY).catch(() => null);
    return value !== SUPPORT_SWITCH_OFF;
}

function asThemselves(user: SessionUser): void {
    if ((user as { viewingAs?: unknown }).viewingAs)
        throw new RemoteRefusal("support.errors.viewingAs");
}

async function requireEnabled(): Promise<void> {
    if (!(await supportEnabled())) throw new RemoteRefusal("support.errors.off");
}

async function requireHelper(user: SessionUser): Promise<void> {
    if (!(await host.session.sessionCan(user, own("remote-desktops.help"))))
        throw new RemoteRefusal("support.errors.notHelper");
}

async function throttle(key: string, limit: number, windowMs: number): Promise<void> {
    const result = await host.rateLimitService.rateLimit(key, limit, windowMs);
    if (!result.ok) throw new RemoteRefusal("support.errors.slowDown");
}

function ticketFor(
    sessionId: string,
    user: SessionUser,
    role: SupportRole
): Promise<SupportTicket> {
    return host.remoteDesktopsHost.mintSupportTicket({ sid: sessionId, uid: user.id, role });
}

/** A keyed tag only this server can make, over a purpose and what it is for. */
function tag(purpose: string, value: string): Promise<string> {
    return host.remoteDesktopsHost.hashSupportRendezvous(`${purpose}:${value}`);
}

/**
 * What both ends bind the handshake to. Derived from this server's own secret
 * rather than from the address each end happens to use, so a helper on the LAN
 * address and a helped computer on the public one agree, and two instances never do.
 */
async function instanceBinding(): Promise<string> {
    return `https://${await tag("instance", "binding")}.polaris.invalid`;
}

/** Constant-time over tags of one fixed length. */
function sameTag(given: string, expected: string): boolean {
    if (given.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < given.length; i += 1) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
}

/**
 * Sessions the account has open on either end, not counting ones abandoned
 * long ago or ones whose code died unredeemed (the relay refuses those too).
 */
function openSessions(userId: string, now: Date): Promise<number> {
    return prisma.supportSession.count({
        where: {
            endedAt: null,
            createdAt: { gt: new Date(now.getTime() - SUPPORT_LIMITS.liveSessionMs) },
            AND: [
                { OR: [{ helperId: userId }, { hostUserId: userId }] },
                {
                    OR: [
                        { code: { is: null } },
                        { code: { is: { consumedAt: { not: null } } } },
                        { code: { is: { revokedAt: null, expiresAt: { gt: now } } } }
                    ]
                }
            ]
        }
    });
}

function isUniqueViolation(caught: unknown): boolean {
    return (
        typeof caught === "object" &&
        caught !== null &&
        (caught as { code?: unknown }).code === "P2002"
    );
}

/**
 * A new code for the caller to show. The caller's end is `role`; whoever types
 * the code takes the other one. Returns the rendezvous digits and the caller's
 * own ticket for the relay.
 */
export async function createSupportCode(
    user: SessionUser,
    input: {
        readonly role: SupportRole;
        readonly mode: "view" | "control";
        readonly origin?: "code" | "call";
    },
    now = new Date()
): Promise<IssuedSupportCode> {
    asThemselves(user);
    await requireEnabled();
    if (input.role === "viewer") await requireHelper(user);
    const shelf = await currentShelf(user);
    await throttle(`remote-support.code:${user.id}`, SUPPORT_LIMITS.codesPerHour, 3_600_000);
    if ((await openSessions(user.id, now)) >= SUPPORT_LIMITS.liveSessionsPerAccount)
        throw new RemoteRefusal("support.errors.busy");

    const expiresAt = new Date(now.getTime() + SUPPORT_LIMITS.codeTtlMs);
    for (let attempt = 0; attempt < SUPPORT_LIMITS.rendezvousTries; attempt += 1) {
        const rendezvous = randomDigits(SUPPORT_CODE_LIMITS.rendezvousDigits);
        const rendezvousHash = await host.remoteDesktopsHost.hashSupportRendezvous(rendezvous);
        // A code that can no longer be redeemed gives its rendezvous back. One that
        // died unredeemed ends its session first: without the code nothing would say
        // the session is dead, and it would count as open again.
        await prisma.supportSession.updateMany({
            where: {
                endedAt: null,
                code: {
                    is: {
                        rendezvousHash,
                        consumedAt: null,
                        OR: [{ expiresAt: { lte: now } }, { revokedAt: { not: null } }]
                    }
                }
            },
            data: { outcome: "expired", reason: "expired", endedAt: now }
        });
        await prisma.supportCode.deleteMany({
            where: {
                rendezvousHash,
                OR: [
                    { expiresAt: { lte: now } },
                    { consumedAt: { not: null } },
                    { revokedAt: { not: null } }
                ]
            }
        });
        try {
            const session = await prisma.supportSession.create({
                data: {
                    helperId: input.role === "viewer" ? user.id : null,
                    hostUserId: input.role === "host" ? user.id : null,
                    orgId: shelf.orgId,
                    mode: input.mode,
                    code: {
                        create: {
                            rendezvousHash,
                            issuerRole: input.role,
                            issuerId: user.id,
                            expiresAt
                        }
                    }
                },
                select: { id: true }
            });
            await host.auditService.recordAudit({
                actorId: user.id,
                action: "remote-desktops.support.code",
                targetType: "SupportSession",
                targetId: session.id,
                metadata: { role: input.role, mode: input.mode, origin: input.origin ?? "code" },
                orgId: shelf.orgId ?? undefined
            });
            return {
                sessionId: session.id,
                rendezvous,
                expiresAt: expiresAt.getTime(),
                ticket: await ticketFor(session.id, user, input.role),
                binding: await instanceBinding(),
                invite:
                    input.role === "viewer"
                        ? `${session.id}.${await tag("invite", session.id)}`
                        : null
            };
        } catch (caught) {
            if (!isUniqueViolation(caught)) throw caught;
        }
    }
    throw new RemoteRefusal("support.errors.busy");
}

/**
 * Take the other end of the session a code's rendezvous names. Every try
 * counts against the account, the address and the code itself, and every way
 * a code can be wrong answers the same sentence, so trying codes says nothing
 * about which ones are live.
 *
 * `as` is the only end the caller can take. A code for the other one is refused
 * before it costs that code a try or its open end.
 */
export async function redeemSupportCode(
    user: SessionUser,
    input: { readonly rendezvous: string; readonly as?: SupportRole },
    now = new Date()
): Promise<RedeemedSupportCode> {
    asThemselves(user);
    await requireEnabled();
    const window = SUPPORT_LIMITS.redeemWindowMs;
    await throttle(
        `remote-support.redeem:user:${user.id}`,
        SUPPORT_LIMITS.redeemsPerAccount,
        window
    );
    const address = await host.requestContext.clientIp().catch(() => undefined);
    if (address)
        await throttle(
            `remote-support.redeem:ip:${address}`,
            SUPPORT_LIMITS.redeemsPerAddress,
            window
        );

    const invalid = () =>
        new RemoteRefusal(
            input.as === "host" ? "support.errors.codeNotForHelp" : "support.errors.codeInvalid"
        );
    const rendezvousHash = await host.remoteDesktopsHost.hashSupportRendezvous(input.rendezvous);
    const code = await prisma.supportCode.findUnique({
        where: { rendezvousHash },
        select: { id: true, sessionId: true, issuerRole: true, issuerId: true }
    });
    if (!code || code.issuerId === user.id) throw invalid();
    const role: SupportRole = code.issuerRole === "host" ? "viewer" : "host";
    if (input.as && input.as !== role) throw invalid();
    const counted = await prisma.supportCode.updateMany({
        where: {
            id: code.id,
            attempts: { lt: SUPPORT_LIMITS.attemptsPerCode },
            consumedAt: null,
            revokedAt: null,
            expiresAt: { gt: now }
        },
        data: { attempts: { increment: 1 } }
    });
    if (counted.count === 0) throw invalid();

    if (role === "viewer") await requireHelper(user);
    if ((await openSessions(user.id, now)) >= SUPPORT_LIMITS.liveSessionsPerAccount)
        throw new RemoteRefusal("support.errors.busy");
    // The empty end is taken once; a second person typing the same code is refused.
    const slot = role === "viewer" ? "helperId" : "hostUserId";
    const taken = await prisma.supportSession.updateMany({
        where: { id: code.sessionId, endedAt: null, OR: [{ [slot]: null }, { [slot]: user.id }] },
        data: { [slot]: user.id }
    });
    if (taken.count === 0) throw invalid();

    const issuer = await prisma.user.findUnique({
        where: { id: code.issuerId },
        select: { name: true }
    });
    await host.auditService.recordAudit({
        actorId: user.id,
        action: "remote-desktops.support.redeem",
        targetType: "SupportSession",
        targetId: code.sessionId,
        metadata: { role }
    });
    return {
        sessionId: code.sessionId,
        role,
        issuerName: issuer?.name ?? "",
        ticket: await ticketFor(code.sessionId, user, role),
        binding: await instanceBinding()
    };
}

// --- Somebody with no account -----------------------------------------------
//
// A guest can only ever be the helped end of a code a helper showed: they can
// show nothing, see nobody's screen, and hold a key for that one session alone.

async function addressThrottle(bucket: string, limit: number): Promise<string> {
    const address = (await host.requestContext.clientIp().catch(() => undefined)) ?? "unknown";
    await throttle(`${bucket}:${address}`, limit, SUPPORT_LIMITS.redeemWindowMs);
    return address;
}

/** The session an invite names, or null when this server did not make it. */
async function invitedSession(invite: string): Promise<string | null> {
    const [sessionId = "", given = ""] = invite.split(".");
    return sameTag(given, await tag("invite", sessionId)) ? sessionId : null;
}

/** Who is asking to help, for the page an invite link opens. Null once the code is gone. */
export async function supportInvite(
    invite: string,
    now = new Date()
): Promise<SupportInviteInfo | null> {
    if (!(await supportEnabled())) return null;
    await addressThrottle("remote-support.invite", SUPPORT_LIMITS.invitesPerAddress);
    const sessionId = await invitedSession(invite);
    if (!sessionId) return null;
    const code = await prisma.supportCode.findUnique({
        where: { sessionId },
        select: {
            issuerId: true,
            issuerRole: true,
            expiresAt: true,
            consumedAt: true,
            revokedAt: true,
            attempts: true,
            session: { select: { endedAt: true, hostUserId: true } }
        }
    });
    if (
        !code ||
        code.issuerRole !== "viewer" ||
        code.consumedAt ||
        code.revokedAt ||
        code.expiresAt <= now ||
        code.attempts >= SUPPORT_LIMITS.attemptsPerCode ||
        code.session.endedAt ||
        code.session.hostUserId
    )
        return null;
    const issuer = await prisma.user.findUnique({
        where: { id: code.issuerId },
        select: { name: true, bannedAt: true }
    });
    if (!issuer || issuer.bannedAt) return null;
    return { helperName: issuer.name, expiresAt: code.expiresAt.getTime() };
}

/**
 * Take the helped end of a helper's code with no account. Digits alone count
 * against the whole instance; the helper's own invite does not, and opens only
 * the session it was made for.
 */
export async function redeemSupportCodeAsGuest(
    rendezvous: string,
    invite?: string,
    now = new Date()
): Promise<GuestSupportSession> {
    await requireEnabled();
    const address = await addressThrottle(
        "remote-support.guest",
        SUPPORT_LIMITS.guestRedeemsPerAddress
    );
    const invited = invite ? await invitedSession(invite) : null;
    if (!invited)
        await throttle(
            "remote-support.guest:all",
            SUPPORT_LIMITS.guestRedeemsPerInstance,
            SUPPORT_LIMITS.redeemWindowMs
        );
    const invalid = () => new RemoteRefusal("support.errors.codeInvalid");
    const rendezvousHash = await host.remoteDesktopsHost.hashSupportRendezvous(rendezvous);
    const code = await prisma.supportCode.findUnique({
        where: { rendezvousHash },
        select: { id: true, sessionId: true, issuerRole: true, issuerId: true }
    });
    if (!code || code.issuerRole !== "viewer") throw invalid();
    if (invited && code.sessionId !== invited) throw invalid();
    const counted = await prisma.supportCode.updateMany({
        where: {
            id: code.id,
            attempts: { lt: SUPPORT_LIMITS.attemptsPerCode },
            consumedAt: null,
            revokedAt: null,
            expiresAt: { gt: now }
        },
        data: { attempts: { increment: 1 } }
    });
    if (counted.count === 0) throw invalid();
    const issuer = await prisma.user.findUnique({
        where: { id: code.issuerId },
        select: { name: true, bannedAt: true }
    });
    if (!issuer || issuer.bannedAt) throw invalid();
    const guestId = newSupportGuestId();
    const taken = await prisma.supportSession.updateMany({
        where: { id: code.sessionId, endedAt: null, hostUserId: null },
        data: { hostUserId: guestId }
    });
    if (taken.count === 0) throw invalid();
    await host.auditService.recordAudit({
        actorId: code.issuerId,
        action: "remote-desktops.support.redeem",
        targetType: "SupportSession",
        targetId: code.sessionId,
        metadata: { role: "host", guest: true, address }
    });
    return {
        sessionId: code.sessionId,
        issuerName: issuer.name,
        ticket: await host.remoteDesktopsHost.mintSupportTicket({
            sid: code.sessionId,
            uid: guestId,
            role: "host"
        }),
        binding: await instanceBinding(),
        guestKey: await tag("guest", `${code.sessionId}:${guestId}`)
    };
}

/** The session a guest's key names, or a refusal that says only that it is over. */
async function guestSession(sessionId: string, key: string): Promise<{ helperId: string | null }> {
    const session = await prisma.supportSession.findUnique({
        where: { id: sessionId },
        select: { helperId: true, hostUserId: true, endedAt: true }
    });
    if (
        !session?.hostUserId ||
        session.endedAt ||
        !sameTag(key, await tag("guest", `${sessionId}:${session.hostUserId}`))
    )
        throw new RemoteRefusal("support.errors.ended");
    return session;
}

export async function guestSupportHelper(
    sessionId: string,
    key: string
): Promise<{ id: string; name: string } | null> {
    const { helperId } = await guestSession(sessionId, key);
    if (!helperId) return null;
    const helper = await prisma.user.findUnique({
        where: { id: helperId },
        select: { name: true }
    });
    return helper ? { id: helperId, name: helper.name } : null;
}

export async function endGuestSupportSession(
    sessionId: string,
    key: string,
    now = new Date()
): Promise<void> {
    const { helperId } = await guestSession(sessionId, key);
    const ended = await prisma.supportSession.updateMany({
        where: { id: sessionId, endedAt: null },
        data: { outcome: "ended", reason: "stopped", endedAt: now }
    });
    if (ended.count > 0 && helperId)
        await host.auditService.recordAudit({
            actorId: helperId,
            action: "remote-desktops.support.ended",
            targetType: "SupportSession",
            targetId: sessionId,
            metadata: { reason: "stopped", guest: true }
        });
}

async function participantRole(user: SessionUser, sessionId: string): Promise<SupportRole> {
    const session = await prisma.supportSession.findUnique({
        where: { id: sessionId },
        select: { helperId: true, hostUserId: true, endedAt: true }
    });
    if (!session || session.endedAt) throw new RemoteRefusal("support.errors.ended");
    if (session.helperId === user.id) return "viewer";
    if (session.hostUserId === user.id) return "host";
    throw new RemoteRefusal("support.errors.ended");
}

/**
 * Who is on the helping end, for the helped person deciding whether to let
 * them in: read from this server, never from what the other end says about
 * itself. Only the helped end may ask; null until somebody took that end.
 */
export async function supportHelper(
    user: SessionUser,
    sessionId: string
): Promise<{ id: string; name: string } | null> {
    if ((await participantRole(user, sessionId)) !== "host")
        throw new RemoteRefusal("support.errors.ended");
    const session = await prisma.supportSession.findUnique({
        where: { id: sessionId },
        select: { helperId: true }
    });
    if (!session?.helperId) return null;
    const helper = await prisma.user.findUnique({
        where: { id: session.helperId },
        select: { name: true }
    });
    return helper ? { id: session.helperId, name: helper.name } : null;
}

/** A fresh ticket for an end that lost its socket (a network change), while the session is live. */
export async function rejoinSupportSession(
    user: SessionUser,
    sessionId: string
): Promise<{ ticket: SupportTicket }> {
    asThemselves(user);
    await requireEnabled();
    const role = await participantRole(user, sessionId);
    if (role === "viewer") await requireHelper(user);
    return { ticket: await ticketFor(sessionId, user, role) };
}

/** End a session from either end. The relay closes both sockets at its next standing check. */
export async function endSupportSession(
    user: SessionUser,
    sessionId: string,
    now = new Date()
): Promise<void> {
    await participantRole(user, sessionId);
    const ended = await prisma.supportSession.updateMany({
        where: { id: sessionId, endedAt: null },
        data: { outcome: "ended", reason: "stopped", endedAt: now }
    });
    await prisma.supportCode.updateMany({
        where: { sessionId, consumedAt: null, revokedAt: null },
        data: { revokedAt: now }
    });
    if (ended.count > 0)
        await host.auditService.recordAudit({
            actorId: user.id,
            action: "remote-desktops.support.ended",
            targetType: "SupportSession",
            targetId: sessionId,
            metadata: { reason: "stopped" }
        });
}

/** Turn remote support on or off for this Polaris. Off ends every live session and code. */
export async function setSupportEnabled(
    user: SessionUser,
    on: boolean,
    now = new Date()
): Promise<{ on: boolean }> {
    asThemselves(user);
    if (!user.isAdmin) throw new RemoteRefusal("support.errors.adminOnly");
    if ((await supportEnabled()) === on) return { on };
    await host.settingStore.setSetting(SUPPORT_SWITCH_KEY, on ? null : SUPPORT_SWITCH_OFF);
    if (!on) {
        await prisma.supportSession.updateMany({
            where: { endedAt: null },
            data: { outcome: "ended", reason: "disabled", endedAt: now }
        });
        await prisma.supportCode.updateMany({
            where: { consumedAt: null, revokedAt: null },
            data: { revokedAt: now }
        });
    }
    await host.auditService.recordAudit({
        actorId: user.id,
        action: on ? "remote-desktops.support.enabled" : "remote-desktops.support.disabled",
        targetType: "Setting",
        targetId: SUPPORT_SWITCH_KEY
    });
    return { on };
}
