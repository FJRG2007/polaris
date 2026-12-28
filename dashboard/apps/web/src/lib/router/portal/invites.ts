/**
 * Invitations of people of this Polaris onto a guest network. The invitation is
 * what the portal checks when its account signs in (`invite-rules`); this file
 * makes, lists and takes back invitations. Sending the card is the caller's.
 *
 * Server-only. The caller has checked who may manage the network.
 */

import { prisma, VISIBLE_USER } from "@polaris/db";
import { inviteStatus, type InviteStatus } from "./invite-rules";
import { inviteListSchema, inviteSchema, MAX_INVITES } from "./schema";
import { dropUsers, portalTarget, type PortalTarget } from "./service";

export interface Invitee {
    readonly userId: string;
    readonly name: string;
}

export interface MadeInvites {
    readonly invitees: Invitee[];
    readonly startsAt: Date;
    readonly endsAt: Date | null;
}

export class InviteRefusal extends Error {
    constructor(readonly code: "gone" | "nobody" | "tooMany") {
        super(code);
    }
}

const guestLogin = (id: string) => `g-${id.slice(0, 8)}`;

/** The accounts an invitation may name: standing ones, never the inviter. */
async function accountsOf(input: ReturnType<typeof inviteSchema.parse>, actorId: string): Promise<Invitee[]> {
    const named =
        input.who.kind === "people"
            ? { id: { in: input.who.userIds, not: actorId } }
            : { id: { not: actorId }, groups: { some: { groupId: input.who.groupId } } };
    const found = await prisma.user.findMany({
        where: { ...named, ...VISIBLE_USER },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
        take: MAX_INVITES + 1
    });
    if (found.length === 0) throw new InviteRefusal("nobody");
    if (found.length > MAX_INVITES) throw new InviteRefusal("tooMany");
    return found.map((one) => ({ userId: one.id, name: one.name }));
}

/** Takes these accounts' logins on one network off the router and ends their access records. */
async function endAccess(
    target: PortalTarget | null,
    routerId: string,
    networkId: string,
    userIds: readonly string[],
    now: Date
): Promise<void> {
    const where = { routerId, networkId, userId: { in: [...userIds] }, revokedAt: null };
    const rows = await prisma.routerPortalGuest.findMany({ where, select: { id: true } });
    if (rows.length === 0) return;
    await prisma.routerPortalGuest.updateMany({ where, data: { revokedAt: now } });
    // An unreachable router is left to the sweep, which removes revoked logins.
    if (target)
        await dropUsers(target.router, target.server, new Set(rows.map((row) => guestLogin(row.id)))).catch(
            (error: unknown) => console.error("polaris: an invited guest could not be disconnected:", error)
        );
}

/**
 * Makes or renews the invitations. A renewed one takes the new window: access
 * already running ends where it now ends, or at once when the window has not opened.
 */
export async function createInvites(input: unknown, actorId: string, now: Date = new Date()): Promise<MadeInvites> {
    const parsed = inviteSchema.parse(input);
    const target = await portalTarget(parsed.r, parsed.n);
    if (!target) throw new InviteRefusal("gone");
    const invitees = await accountsOf(parsed, actorId);
    const startsAt = parsed.startsAt ? new Date(parsed.startsAt) : now;
    const endsAt = parsed.endsAt ? new Date(parsed.endsAt) : null;
    const userIds = invitees.map((one) => one.userId);
    await prisma.$transaction(
        userIds.map((userId) => {
            const data = { invitedById: actorId, startsAt, endsAt, revokedAt: null, createdAt: now };
            return prisma.routerPortalInvite.upsert({
                where: { routerId_networkId_userId: { routerId: parsed.r, networkId: parsed.n, userId } },
                create: { routerId: parsed.r, networkId: parsed.n, userId, ...data },
                update: data
            });
        })
    );
    if (startsAt.getTime() > now.getTime()) await endAccess(target, parsed.r, parsed.n, userIds, now);
    else if (endsAt)
        await prisma.routerPortalGuest.updateMany({
            where: {
                routerId: parsed.r,
                networkId: parsed.n,
                userId: { in: userIds },
                revokedAt: null,
                OR: [{ expiresAt: null }, { expiresAt: { gt: endsAt } }]
            },
            data: { expiresAt: endsAt }
        });
    return { invitees, startsAt, endsAt };
}

/** Takes an invitation back and disconnects whoever used it. Returns the network's router. */
export async function revokeInvite(id: string, now: Date = new Date()): Promise<{ routerId: string; userId: string }> {
    const invite = await prisma.routerPortalInvite.findUnique({ where: { id } });
    if (!invite) throw new InviteRefusal("gone");
    await prisma.routerPortalInvite.update({ where: { id }, data: { revokedAt: invite.revokedAt ?? now } });
    await endAccess(
        await portalTarget(invite.routerId, invite.networkId),
        invite.routerId,
        invite.networkId,
        [invite.userId],
        now
    );
    return { routerId: invite.routerId, userId: invite.userId };
}

export interface InviteDevice {
    readonly mac: string;
    /** Null when the router could not be asked. */
    readonly online: boolean | null;
}

export interface InviteView {
    readonly id: string;
    /** "" when the account is gone. */
    readonly name: string;
    readonly username: string;
    readonly status: InviteStatus;
    readonly startsAt: string;
    readonly endsAt: string | null;
    readonly devices: InviteDevice[];
}

/** Which access records the router has online; null when it cannot be asked. */
async function onlineLogins(routerId: string, networkId: string): Promise<Set<string> | null> {
    const target = await portalTarget(routerId, networkId);
    if (!target) return null;
    try {
        const active = await target.router.list("/ip/hotspot/active");
        return new Set(active.flatMap((one) => (one.server === target.server && one.user ? [one.user] : [])));
    } catch {
        return null;
    }
}

function readCursor(cursor: string | null): { createdAt: Date; id: string } | null {
    if (!cursor) return null;
    const [time, id] = cursor.split("_");
    const createdAt = new Date(Number(time));
    return id && /^[0-9a-f-]{36}$/i.test(id) && !Number.isNaN(createdAt.getTime()) ? { createdAt, id } : null;
}

/** One page of a network's invitations, newest first. */
export async function listInvitePage(
    input: unknown,
    now: Date = new Date()
): Promise<{ items: InviteView[]; next: string | null }> {
    const { r, n, cursor, limit } = inviteListSchema.parse(input);
    const after = readCursor(cursor);
    const found = await prisma.routerPortalInvite.findMany({
        where: {
            routerId: r,
            networkId: n,
            ...(after
                ? {
                      OR: [
                          { createdAt: { lt: after.createdAt } },
                          { createdAt: after.createdAt, id: { lt: after.id } }
                      ]
                  }
                : {})
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1
    });
    const rows = found.slice(0, limit);
    if (rows.length === 0) return { items: [], next: null };
    const userIds = rows.map((row) => row.userId);
    const [users, records, online] = await Promise.all([
        prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, username: true } }),
        prisma.routerPortalGuest.findMany({
            where: {
                routerId: r,
                networkId: n,
                userId: { in: userIds },
                revokedAt: null,
                OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
            },
            select: { id: true, userId: true, mac: true },
            orderBy: { createdAt: "desc" },
            take: limit * 10
        }),
        onlineLogins(r, n)
    ]);
    const byId = new Map(users.map((one) => [one.id, one] as const));
    const last = rows[rows.length - 1]!;
    return {
        items: rows.map((row) => {
            const devices = new Map<string, InviteDevice>();
            let connected = false;
            for (const record of records) {
                if (record.userId !== row.userId) continue;
                connected = true;
                if (!record.mac) continue;
                const on = online ? online.has(guestLogin(record.id)) : null;
                devices.set(record.mac, { mac: record.mac, online: devices.get(record.mac)?.online || on });
            }
            return {
                id: row.id,
                name: byId.get(row.userId)?.name ?? "",
                username: byId.get(row.userId)?.username ?? "",
                status: inviteStatus(row, connected, now),
                startsAt: row.startsAt.toISOString(),
                endsAt: row.endsAt?.toISOString() ?? null,
                devices: [...devices.values()]
            };
        }),
        next: found.length > limit ? `${last.createdAt.getTime()}_${last.id}` : null
    };
}
