/**
 * Unattended access (docs/remote-support-plan.md, phase 8): a computer running
 * Polaris desktop asks to be approved, its owner approves it and sets who may
 * connect and when, and from then on it dials out every few seconds for the
 * connections waiting for it. Sessions cross the same relay as remote support.
 *
 * Who may do what:
 * - Approving a computer needs `remote-desktops.devices`, the code it shows and
 *   a fresh proof of identity; changing its policy needs the proof again.
 * - Connecting needs the computer to be one's own, or to be named on it, plus a
 *   fresh proof spent on that one connection, inside the allowed hours.
 * - The computer itself proves nothing but its token. Whoever connects proves
 *   the computer's access key to the computer, end to end, which this server
 *   never sees.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { own } from "./own-permission";
import { currentShelf } from "./access";
import { host } from "@polaris/app-host";
import { RemoteRefusal } from "./outcome";
import { supportEnabled } from "./support";
import {
    randomSupportKey,
    supportScheduleLeftMs
} from "@polaris/core/support-protocol";
import {
    PAIRING_CODE_LENGTH,
    UNATTENDED_LIMITS,
    type AgentState,
    type PairingStarted,
    type UnattendedConnection,
    type UnattendedDevice,
    type UnattendedOffer,
    type UnattendedPolicy
} from "../model/unattended";

type SessionUser = Awaited<ReturnType<typeof host.session.requireUser>>;

/** The step-up purpose every change and every connection asks for. */
export const UNATTENDED_STEP_UP = "remote-unattended";

/** The action has to be tried again after a proof of identity. */
export class StepUpNeeded extends Error {}

function tag(purpose: string, value: string): Promise<string> {
    return host.remoteDesktopsHost.hashSupportRendezvous(`${purpose}:${value}`);
}

async function binding(): Promise<string> {
    return `https://${await tag("instance", "binding")}.polaris.invalid`;
}

function asThemselves(user: SessionUser): void {
    if ((user as { viewingAs?: unknown }).viewingAs)
        throw new RemoteRefusal("support.errors.viewingAs");
}

async function requireEnabled(): Promise<void> {
    if (!(await supportEnabled())) throw new RemoteRefusal("support.errors.off");
}

async function throttle(key: string, limit: number): Promise<void> {
    const result = await host.rateLimitService.rateLimit(key, limit, UNATTENDED_LIMITS.windowMs);
    if (!result.ok) throw new RemoteRefusal("support.errors.slowDown");
}

async function address(): Promise<string> {
    return (await host.requestContext.clientIp().catch(() => undefined)) ?? "unknown";
}

async function requireDevices(user: SessionUser): Promise<void> {
    if (!(await host.session.sessionCan(user, own("remote-desktops.devices"))))
        throw new RemoteRefusal("unattended.errors.notAllowed");
}

async function prove(user: SessionUser): Promise<void> {
    if (!(await host.stepUpGrant.spendStepUp(user.id, user.sessionId, UNATTENDED_STEP_UP)))
        throw new StepUpNeeded();
}

async function audit(
    actorId: string,
    action: string,
    deviceId: string,
    metadata: Record<string, unknown> = {},
    orgId?: string | null
): Promise<void> {
    await host.auditService.recordAudit({
        actorId,
        action,
        targetType: "SupportDevice",
        targetId: deviceId,
        metadata,
        orgId: orgId ?? undefined
    });
}

/** Close a computer's live sessions; the relay hears of it at its next check. */
async function endDeviceSessions(
    deviceId: string,
    reason: "stopped" | "disabled",
    now: Date
): Promise<void> {
    await prisma.supportSession.updateMany({
        where: { deviceId, endedAt: null },
        data: { outcome: "ended", reason, endedAt: now }
    });
}

// --- The computer's side -----------------------------------------------------

export async function startPairing(
    input: { readonly name: string; readonly platform: string },
    now = new Date()
): Promise<PairingStarted> {
    await requireEnabled();
    await throttle(
        `remote-unattended.pair:${await address()}`,
        UNATTENDED_LIMITS.pairingsPerAddress
    );
    await throttle("remote-unattended.pair:all", UNATTENDED_LIMITS.pairingsPerInstance);
    await prisma.supportPairing.deleteMany({ where: { expiresAt: { lte: now } } });
    const code = randomSupportKey(PAIRING_CODE_LENGTH);
    const token = randomSupportKey(40);
    const expiresAt = new Date(now.getTime() + UNATTENDED_LIMITS.pairingTtlMs);
    await prisma.supportPairing.create({
        data: {
            codeHash: await tag("pair-code", code),
            tokenHash: await tag("device-token", token),
            name: input.name,
            platform: input.platform,
            expiresAt
        }
    });
    return { code, token, expiresAt: expiresAt.getTime() };
}

async function deviceOf(token: string) {
    return prisma.supportDevice.findUnique({
        where: { tokenHash: await tag("device-token", token) },
        select: {
            id: true,
            userId: true,
            enabled: true,
            revokedAt: true,
            lastSeenAt: true,
            locked: true
        }
    });
}

/** What the computer asks every few seconds: whether it is approved, and who is waiting. */
export async function pollDevice(
    input: { readonly token: string; readonly locked: boolean },
    now = new Date()
): Promise<AgentState> {
    const device = await deviceOf(input.token);
    if (!device) {
        const pairing = await prisma.supportPairing.findUnique({
            where: { tokenHash: await tag("device-token", input.token) },
            select: { expiresAt: true }
        });
        if (pairing && pairing.expiresAt > now) return { state: "pending" };
        await throttle(
            `remote-unattended.unknown:${await address()}`,
            UNATTENDED_LIMITS.unknownTokensPerAddress
        );
        return { state: "revoked" };
    }
    if (!device.enabled || device.revokedAt) return { state: "revoked" };
    const owner = await prisma.user.findUnique({
        where: { id: device.userId },
        select: { name: true, bannedAt: true }
    });
    if (!owner || owner.bannedAt) return { state: "revoked" };
    // Written when it says something new, not on every call.
    const stale =
        !device.lastSeenAt ||
        now.getTime() - device.lastSeenAt.getTime() > UNATTENDED_LIMITS.onlineMs / 3;
    if (stale || device.locked !== input.locked)
        await prisma.supportDevice.update({
            where: { id: device.id },
            data: { lastSeenAt: now, locked: input.locked }
        });
    const offer =
        input.locked || !(await supportEnabled())
            ? null
            : await waitingOffer(device.id, device.userId, now);
    return { state: "approved", ownerName: owner.name, offer };
}

async function waitingOffer(
    deviceId: string,
    ownerId: string,
    now: Date
): Promise<UnattendedOffer | null> {
    const session = await prisma.supportSession.findFirst({
        where: {
            deviceId,
            endedAt: null,
            hostJoinedAt: null,
            createdAt: { gt: new Date(now.getTime() - UNATTENDED_LIMITS.offerMs) },
            endsAt: { gt: now }
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, helperId: true, endsAt: true }
    });
    if (!session?.helperId || !session.endsAt) return null;
    const viewer = await prisma.user.findUnique({
        where: { id: session.helperId },
        select: { name: true }
    });
    if (!viewer) return null;
    return {
        sessionId: session.id,
        viewerName: viewer.name,
        ticket: await host.remoteDesktopsHost.mintSupportTicket({
            sid: session.id,
            uid: ownerId,
            role: "host"
        }),
        binding: await binding(),
        endsAt: session.endsAt.getTime()
    };
}

/** The computer ends a session, or says it will not take it. */
export async function endFromDevice(
    input: { readonly token: string; readonly id: string },
    now = new Date()
): Promise<void> {
    const device = await deviceOf(input.token);
    if (!device) return;
    await prisma.supportSession.updateMany({
        where: { id: input.id, deviceId: device.id, endedAt: null },
        data: { outcome: "ended", reason: "stopped", endedAt: now }
    });
}

/** "Turn off remote access" on the computer itself. */
export async function revokeFromDevice(token: string, now = new Date()): Promise<void> {
    const device = await deviceOf(token);
    if (!device || device.revokedAt) return;
    await prisma.supportDevice.update({
        where: { id: device.id },
        data: { enabled: false, revokedAt: now, tokenHash: null }
    });
    await endDeviceSessions(device.id, "disabled", now);
    await audit(device.userId, "remote-desktops.support.device.revoked", device.id, {
        from: "computer"
    });
}

// --- The people's side --------------------------------------------------------

export async function lookupPairing(
    user: SessionUser,
    code: string,
    now = new Date()
): Promise<{ name: string; platform: string }> {
    asThemselves(user);
    await requireEnabled();
    await requireDevices(user);
    await throttle(
        `remote-unattended.approve:${user.id}`,
        UNATTENDED_LIMITS.approvalsPerAccount
    );
    const pairing = await prisma.supportPairing.findUnique({
        where: { codeHash: await tag("pair-code", code) },
        select: { name: true, platform: true, expiresAt: true }
    });
    if (!pairing || pairing.expiresAt <= now) throw new RemoteRefusal("unattended.errors.code");
    return { name: pairing.name, platform: pairing.platform };
}

/** The accounts a policy names, by email or username. */
async function namedAccounts(people: readonly string[], ownerId: string): Promise<string[]> {
    if (people.length === 0) return [];
    const rows = await prisma.user.findMany({
        where: {
            bannedAt: null,
            OR: people.map((person) =>
                person.includes("@")
                    ? { email: { equals: person, mode: "insensitive" as const } }
                    : { username: { equals: person, mode: "insensitive" as const } }
            )
        },
        select: { id: true, email: true, username: true }
    });
    const found = new Set(
        rows.flatMap((row) => [row.email.toLowerCase(), row.username?.toLowerCase() ?? ""])
    );
    if (people.some((person) => !found.has(person)))
        throw new RemoteRefusal("unattended.errors.unknownPerson");
    return rows.map((row) => row.id).filter((id) => id !== ownerId);
}

async function policyData(user: SessionUser, policy: UnattendedPolicy) {
    const allowedUserIds = await namedAccounts(policy.people, user.id);
    return {
        allowedUserIds,
        policy: allowedUserIds.length > 0 ? "granted" : "owner",
        days: policy.days,
        fromMinute: policy.fromMinute,
        toMinute: policy.toMinute,
        timeZone: policy.timeZone,
        maxSessionMinutes: policy.maxSessionMinutes
    };
}

export async function approvePairing(
    user: SessionUser,
    input: { readonly code: string; readonly policy: UnattendedPolicy },
    now = new Date()
): Promise<{ id: string }> {
    await lookupPairing(user, input.code, now);
    const data = await policyData(user, input.policy);
    const owned = await prisma.supportDevice.count({
        where: { userId: user.id, revokedAt: null }
    });
    if (owned >= UNATTENDED_LIMITS.devicesPerAccount)
        throw new RemoteRefusal("unattended.errors.tooMany");
    const shelf = await currentShelf(user);
    await prove(user);
    const codeHash = await tag("pair-code", input.code);
    const pairing = await prisma.supportPairing.findUnique({ where: { codeHash } });
    if (!pairing) throw new RemoteRefusal("unattended.errors.code");
    // Spent first: a code approves one computer for one person.
    const taken = await prisma.supportPairing.deleteMany({
        where: { id: pairing.id, expiresAt: { gt: now } }
    });
    if (taken.count === 0) throw new RemoteRefusal("unattended.errors.code");
    const device = await prisma.supportDevice.create({
        data: {
            userId: user.id,
            orgId: shelf.orgId,
            name: pairing.name,
            platform: pairing.platform,
            tokenHash: pairing.tokenHash,
            ...data
        },
        select: { id: true }
    });
    await audit(
        user.id,
        "remote-desktops.support.device.approved",
        device.id,
        { name: pairing.name, people: data.allowedUserIds.length },
        shelf.orgId
    );
    return { id: device.id };
}

async function ownDevice(user: SessionUser, id: string) {
    const device = await prisma.supportDevice.findUnique({
        where: { id },
        select: { id: true, userId: true, revokedAt: true, orgId: true }
    });
    if (!device || device.userId !== user.id || device.revokedAt)
        throw new RemoteRefusal("unattended.errors.gone");
    return device;
}

export async function updateDevice(
    user: SessionUser,
    input: { readonly id: string; readonly policy: UnattendedPolicy },
    now = new Date()
): Promise<void> {
    asThemselves(user);
    await requireDevices(user);
    const device = await ownDevice(user, input.id);
    const data = await policyData(user, input.policy);
    await prove(user);
    await prisma.supportDevice.update({ where: { id: device.id }, data });
    // A tighter policy applies to whoever is connected too.
    await endDeviceSessions(device.id, "stopped", now);
    await audit(user.id, "remote-desktops.support.device.changed", device.id, {}, device.orgId);
}

/** Turning access off takes nothing but being its owner. */
export async function revokeDevice(user: SessionUser, id: string, now = new Date()): Promise<void> {
    asThemselves(user);
    const device = await ownDevice(user, id);
    await prisma.supportDevice.update({
        where: { id: device.id },
        data: { enabled: false, revokedAt: now, tokenHash: null }
    });
    await endDeviceSessions(device.id, "disabled", now);
    await audit(user.id, "remote-desktops.support.device.revoked", device.id, {}, device.orgId);
}

export async function listDevices(
    user: SessionUser,
    now = new Date()
): Promise<UnattendedDevice[]> {
    const rows = await prisma.supportDevice.findMany({
        where: {
            revokedAt: null,
            enabled: true,
            OR: [{ userId: user.id }, { allowedUserIds: { has: user.id } }]
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: 200,
        include: {
            sessions: {
                orderBy: { createdAt: "desc" },
                take: UNATTENDED_LIMITS.recentSessions,
                select: {
                    id: true,
                    helperId: true,
                    outcome: true,
                    createdAt: true,
                    endedAt: true
                }
            }
        }
    });
    const ids = rows.flatMap((row) => [
        row.userId,
        ...row.allowedUserIds,
        ...row.sessions.map((session) => session.helperId ?? "")
    ]);
    const people = await prisma.user.findMany({
        where: { id: { in: [...new Set(ids)].filter(Boolean) } },
        select: { id: true, name: true, email: true, username: true }
    });
    const byId = new Map(people.map((person) => [person.id, person]));
    return rows.map((row) => {
        const mine = row.userId === user.id;
        return {
            id: row.id,
            name: row.name,
            platform: row.platform,
            mine,
            ownerName: byId.get(row.userId)?.name ?? "",
            online:
                row.lastSeenAt !== null &&
                now.getTime() - row.lastSeenAt.getTime() < UNATTENDED_LIMITS.onlineMs,
            locked: row.locked,
            lastSeenAt: row.lastSeenAt?.getTime() ?? null,
            policy: mine
                ? {
                      people: row.allowedUserIds.flatMap((id) => {
                          const person = byId.get(id);
                          return person ? [person.username ?? person.email] : [];
                      }),
                      days: row.days,
                      fromMinute: row.fromMinute,
                      toMinute: row.toMinute,
                      timeZone: row.timeZone,
                      maxSessionMinutes: row.maxSessionMinutes
                  }
                : null,
            sessions: mine
                ? row.sessions.map((session) => ({
                      id: session.id,
                      person: byId.get(session.helperId ?? "")?.name ?? "",
                      outcome: session.outcome,
                      createdAt: session.createdAt.getTime(),
                      endedAt: session.endedAt?.getTime() ?? null
                  }))
                : []
        };
    });
}

/**
 * Start a connection to a computer. Every check comes before the proof is
 * spent, so a refusal for the hour or an offline computer does not cost one.
 */
export async function connectDevice(
    user: SessionUser,
    id: string,
    now = new Date()
): Promise<UnattendedConnection> {
    asThemselves(user);
    await requireEnabled();
    const device = await prisma.supportDevice.findUnique({ where: { id } });
    const mine = device?.userId === user.id;
    if (
        !device ||
        device.revokedAt ||
        !device.enabled ||
        (!mine && !device.allowedUserIds.includes(user.id))
    )
        throw new RemoteRefusal("unattended.errors.gone");
    if (mine) await requireDevices(user);
    else if (!(await host.session.sessionCan(user, own("remote-desktops.help"))))
        throw new RemoteRefusal("support.errors.notHelper");
    if (
        !device.lastSeenAt ||
        now.getTime() - device.lastSeenAt.getTime() >= UNATTENDED_LIMITS.onlineMs
    )
        throw new RemoteRefusal("unattended.errors.offline");
    if (device.locked) throw new RemoteRefusal("unattended.errors.locked");
    const left = supportScheduleLeftMs(device, now);
    if (left === null) throw new RemoteRefusal("unattended.errors.hours");

    // Sessions that will never be anything give their place back.
    const offered = new Date(now.getTime() - UNATTENDED_LIMITS.offerMs);
    await prisma.supportSession.updateMany({
        where: {
            kind: "unattended",
            endedAt: null,
            OR: [{ deviceId: device.id }, { helperId: user.id }],
            AND: [
                {
                    OR: [
                        { endsAt: { lte: now } },
                        { outcome: "waiting", createdAt: { lte: offered } },
                        {
                            createdAt: { lte: offered },
                            lastSeenAt: {
                                lte: new Date(now.getTime() - UNATTENDED_LIMITS.silentMs)
                            }
                        }
                    ]
                }
            ]
        },
        data: { outcome: "expired", reason: "expired", endedAt: now }
    });
    const busy = await prisma.supportSession.count({
        where: { deviceId: device.id, endedAt: null }
    });
    if (busy > 0) throw new RemoteRefusal("unattended.errors.busy");
    await prove(user);

    const endsAt = new Date(now.getTime() + Math.min(left, device.maxSessionMinutes * 60_000));
    const session = await prisma.supportSession.create({
        data: {
            kind: "unattended",
            helperId: user.id,
            hostUserId: device.userId,
            deviceId: device.id,
            orgId: device.orgId,
            mode: "control",
            hostName: device.name,
            endsAt
        },
        select: { id: true }
    });
    await audit(
        user.id,
        "remote-desktops.support.device.connect",
        device.id,
        { sessionId: session.id, hostUserId: device.userId },
        device.orgId
    );
    return {
        sessionId: session.id,
        ticket: await host.remoteDesktopsHost.mintSupportTicket({
            sid: session.id,
            uid: user.id,
            role: "viewer"
        }),
        binding: await binding()
    };
}
