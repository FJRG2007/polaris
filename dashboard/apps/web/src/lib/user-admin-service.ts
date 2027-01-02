/**
 * The people directory behind /admin/users, and every change an administrator
 * can make to somebody else's account.
 *
 * Reading is one query: the directory shows who someone is, what they may do,
 * how they get in, and where from, and answering that per row would be a page of
 * round trips. Writing is one function per decision, each of which records an
 * audit entry - who did what to whom is the whole point of an operator surface.
 *
 * Two guards run through all of it: nobody may act on themselves in a way that
 * locks the instance (a self-ban, a self-demotion, a self-delete), and the last
 * administrator standing cannot be removed, banned or demoted. An instance with
 * no reachable administrator is only recoverable from the database.
 */

import { recordAudit } from "@/lib/audit-service";
import { z } from "zod";
import { prisma, VISIBLE_USER, type Prisma } from "@polaris/db";
import {
    after,
    decodeCursor,
    MAX_PAGE,
    pageOf,
    pageSize,
    type Page
} from "@/lib/pagination/cursor";
import { DIRECTORY_FILTERS, type DirectoryFilter } from "@/lib/user-directory-filters";
import { like } from "@/lib/rich-text/mention-service";
import { discardAvatars } from "@/lib/avatar-service";
import { discardPersonalDrive } from "@/lib/personal-drive";
import { revokeSessionsRefusedByRules } from "@/lib/session-guard";
import { parseStringList, type AccessRulesInput } from "@polaris/core";
import { notifySessionsClosed } from "@/lib/notifications/session-events";
import { revokeDeviceSession, revokeAllDeviceSessions } from "@/lib/device-sessions/sessions";
import { revokeExtensionSessions } from "@/lib/extension/sessions";
import { endTerminalSessions } from "@/lib/terminal-sessions";
import { rememberGone } from "@/lib/gone-accounts";
import { markPrincipalsMoved, updateEnforcedRules, type AccessGroupView } from "@polaris/auth";
import { readerWords } from "@/lib/i18n/reader-words";
import { refreshVpnAccessLater } from "@/lib/vpn/refresh";
import { forgetPrincipal, sweepOrphanGrants } from "@/lib/access/forget";

/** One person, as the directory lists them. */
export interface DirectoryUser {
    id: string;
    name: string;
    email: string;
    username: string | null;
    company: string | null;
    isAdmin: boolean;
    banned: boolean;
    banReason: string | null;
    bannedAt: string | null;
    /** When the ban lifts by itself, for a suspension rather than a ban. */
    bannedUntil: string | null;
    emailVerified: boolean;
    /** The number on the account, and whether it has been proved. Null where
     *  there is none, which is the state in which there is nothing to verify. */
    phone: string | null;
    phoneVerified: boolean;
    twoFactorEnabled: boolean;
    /** Roles held directly, and the groups they belong to. */
    roles: string[];
    groups: string[];
    /** Where the most recent session was last seen. The sessions themselves are
     *  read when a record is opened, not with the directory. */
    lastSeenAt: string | null;
    lastIp: string | null;
    lastCountry: string | null;
    createdAt: string;
    /** The limits an administrator imposed, as the editor reads them back. */
    enforced: AccessRulesInput;
}

/**
 * What describing one account takes, declared once.
 *
 * The list and one person's own page read it through the same select and the
 * same mapper: a record that disagreed with the row it was opened from would be
 * two answers to one question, and the row is the one nobody re-checks.
 */
const DIRECTORY_SELECT = {
    id: true,
    name: true,
    email: true,
    username: true,
    company: true,
    isAdmin: true,
    bannedAt: true,
    banReason: true,
    bannedUntil: true,
    emailVerified: true,
    // The primary number, the one the directory shows and an administrator marks.
    phones: { select: { phone: true, verifiedAt: true }, orderBy: { primary: "desc" }, take: 1 },
    twoFactorEnabled: true,
    createdAt: true,
    roles: { select: { role: { select: { name: true } } } },
    groups: { select: { group: { select: { name: true } } } },
    accessGroupBindings: { where: { enforced: true }, select: { groupId: true } },
    security: { select: { adminCidrs: true, adminCountries: true, adminContinents: true } },
    // The freshest session tells the directory when this account was last
    // actually used, and from where.
    sessionStates: {
        orderBy: { lastSeenAt: "desc" },
        take: 1,
        select: { lastSeenAt: true, ip: true, country: true }
    }
} as const;

/** The rows the list reads, and the shape the mapper below is written against.
 *  Oldest first, the id breaking ties, which is also the order a page resumes
 *  in - see `pagination/cursor`. */
function readDirectoryRows(where: Prisma.UserWhereInput = {}, take?: number) {
    return prisma.user.findMany({
        where,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: DIRECTORY_SELECT,
        ...(take === undefined ? {} : { take })
    });
}

type DirectoryRow = Awaited<ReturnType<typeof readDirectoryRows>>[number];

function toDirectoryUser(row: DirectoryRow): DirectoryUser {
    const latest = row.sessionStates[0];
    return {
        id: row.id,
        name: row.name,
        email: row.email,
        username: row.username,
        company: row.company,
        isAdmin: row.isAdmin,
        banned: row.bannedAt !== null,
        banReason: row.banReason,
        bannedAt: row.bannedAt?.toISOString() ?? null,
        bannedUntil: row.bannedUntil?.toISOString() ?? null,
        emailVerified: row.emailVerified,
        phone: row.phones[0]?.phone ?? null,
        phoneVerified: Boolean(row.phones[0]?.verifiedAt),
        twoFactorEnabled: row.twoFactorEnabled,
        roles: row.roles.map((entry) => entry.role.name),
        groups: row.groups.map((entry) => entry.group.name),
        lastSeenAt: latest?.lastSeenAt.toISOString() ?? null,
        lastIp: latest?.ip ?? null,
        lastCountry: latest?.country ?? null,
        createdAt: row.createdAt.toISOString(),
        enforced: {
            groupIds: row.accessGroupBindings.map((binding) => binding.groupId),
            allowedCidrs: parseStringList(row.security?.adminCidrs),
            allowedCountries: parseStringList(row.security?.adminCountries),
            allowedContinents: parseStringList(row.security?.adminContinents)
        }
    };
}

export const directoryQuerySchema = z.object({
    cursor: z.string().max(200).nullish(),
    query: z.string().trim().max(200).default(""),
    filter: z.enum(DIRECTORY_FILTERS).default("all"),
    limit: z.number().int().min(1).max(MAX_PAGE).optional()
});

export type DirectoryQuery = z.input<typeof directoryQuerySchema>;

/** How many people a page of the directory holds. Enough to fill a tall screen
 *  twice, so the next page is asked for well before anybody reaches the end. */
export const DIRECTORY_PAGE = 50;

/** A limit an administrator imposed, which a stored empty list is not - the
 *  columns default to "[]" and are written back that way when cleared. */
const NO_LIST = "[]";

/** What a cut and a search mean, as a query - so the database narrows the
 *  directory rather than the page, and a page is always full. */
function directoryWhere(filter: DirectoryFilter, query: string): Prisma.UserWhereInput {
    const where: Prisma.UserWhereInput[] = [];
    if (filter === "admins") where.push({ isAdmin: true });
    if (filter === "banned") where.push({ bannedAt: { not: null } });
    if (filter === "limited")
        where.push({
            OR: [
                { accessGroupBindings: { some: { enforced: true } } },
                {
                    security: {
                        is: {
                            OR: [
                                { adminCidrs: { not: NO_LIST } },
                                { adminCountries: { not: NO_LIST } },
                                { adminContinents: { not: NO_LIST } }
                            ]
                        }
                    }
                }
            ]
        });
    const needle = query.trim();
    if (needle) {
        const contains = like(needle);
        where.push({
            OR: [
                { name: contains },
                { email: contains },
                { username: contains },
                { company: contains },
                { roles: { some: { role: { name: contains } } } },
                { groups: { some: { group: { name: contains } } } }
            ]
        });
    }
    return where.length === 0 ? {} : { AND: where };
}

/**
 * One page of the directory, narrowed by a cut and a search, and where the next
 * one starts.
 *
 * Narrowed in the database: the directory used to read every account there is
 * and filter them on screen, which is a page that grows with the instance until
 * it is the slowest thing in it.
 */
export async function listUserDirectoryPage(
    input: DirectoryQuery = {}
): Promise<Page<DirectoryUser>> {
    const parsed = directoryQuerySchema.parse(input);
    const size = pageSize(parsed.limit, DIRECTORY_PAGE);
    const keyset = decodeCursor(parsed.cursor);
    const filtered = directoryWhere(parsed.filter, parsed.query);
    const rows = await readDirectoryRows(
        keyset ? { AND: [filtered, after("createdAt", keyset)] } : filtered,
        size + 1
    );
    const page = pageOf(rows, size, (row) => ({ at: row.createdAt, id: row.id }));
    return { items: page.items.map(toDirectoryUser), next: page.next };
}

/** One account, described exactly as the directory describes it. Null when there
 *  is no such person, which the page turns into a 404. */
export async function getDirectoryUser(id: string): Promise<DirectoryUser | null> {
    const row = await prisma.user.findUnique({ where: { id }, select: DIRECTORY_SELECT });
    return row ? toDirectoryUser(row) : null;
}

/** The access groups an administrator can impose, i.e. the ones they own. */
export async function listImposableGroups(adminId: string): Promise<AccessGroupView[]> {
    const rows = await prisma.accessGroup.findMany({
        where: { ownerId: adminId },
        orderBy: { name: "asc" },
        include: { _count: { select: { apiKeys: true, users: true } } }
    });
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        allowedCidrs: parseStringList(row.allowedCidrs),
        allowedCountries: parseStringList(row.allowedCountries),
        allowedContinents: parseStringList(row.allowedContinents),
        apiKeyCount: row._count.apiKeys,
        appliedToSignIn: row._count.users > 0
    }));
}

/** Refuse a change that would leave the instance with no way back in. */
async function wouldStrandInstance(userId: string): Promise<boolean> {
    const target = await prisma.user.findUnique({
        where: { id: userId },
        select: { isAdmin: true }
    });
    if (!target?.isAdmin) return false;
    const others = await prisma.user.count({
        where: { isAdmin: true, ...VISIBLE_USER, id: { not: userId } }
    });
    return others === 0;
}

/**
 * End every session a user holds, so a change to their access is immediate.
 *
 * The stamp travels with it. A service behind a Polaris login is guarded offline from a
 * signed token, so ending the sessions here left the person still being served by every
 * route they already held one for - for hours. Marking the account re-decided is what
 * reaches those guards.
 */
async function dropSessions(userId: string): Promise<number> {
    const { count } = await prisma.session.deleteMany({ where: { userId } });
    const extensions = await revokeExtensionSessions(userId);
    const terminals = await revokeAllDeviceSessions(userId);
    // The shells it has open on servers and containers, which no sign-in check
    // reaches once they are attached (VULN-0038).
    await endTerminalSessions(userId);
    await markPrincipalsMoved([userId]);
    // Their sealed-chat devices and key requests leave with them (`device-handover.ts`).
    await import("@/lib/chat/e2ee/device-handover")
        .then((handover) => handover.sessionsEnded(userId))
        .catch(() => undefined);
    return count + extensions + terminals;
}

/** End the agent sessions working for somebody being banned. Loaded on demand:
 *  the session machinery is heavy and nothing else here needs it. A failure is
 *  logged rather than undoing the ban - their tokens are refused on every call
 *  anyway, from the ban itself. */
async function endAgentSessions(userId: string): Promise<void> {
    try {
        const { endSessionsOf } = await import("@/lib/agents/session-queue");
        await endSessionsOf(userId);
    } catch (error) {
        console.error("polaris: could not end a banned user's agent sessions", error);
    }
}

/** The longest a suspension can run before it is simply a ban. A year, so a
 *  season-long exclusion is expressible and a typo is not permanent. */
export const MAX_SUSPENSION_MINUTES = 365 * 24 * 60;

/**
 * Shut an account, for a while or for good.
 *
 * The difference is one column. `bannedAt` is what fifteen other places read to
 * decide whether somebody is banned, and it goes on meaning exactly that; a
 * suspension is the same ban plus a note of when it lifts, which the sweep below
 * acts on. Doing it the other way round - teaching every one of those places
 * about an end date - is fifteen chances to let a suspended account in.
 */
export async function banUser(
    actorId: string,
    userId: string,
    reason: string,
    /** How long it lasts. Absent, or zero, is a ban with no end. */
    minutes?: number
): Promise<{ error?: string }> {
    if (userId === actorId) return { error: (await readerWords("api"))("refusals.users.banSelf") };
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!target) return { error: (await readerWords("drive"))("errors.userNotFound") };
    if (await wouldStrandInstance(userId))
        return { error: (await readerWords("api"))("refusals.users.lastAdmin") };

    const length = Math.trunc(minutes ?? 0);
    if (length < 0 || length > MAX_SUSPENSION_MINUTES)
        return { error: (await readerWords("api"))("refusals.users.notALength") };
    // Both from one instant: taken separately, a suspension's length is off by
    // however long the two calls were apart, which is the sort of thing that is
    // fine until somebody is comparing the two columns.
    const now = new Date();
    const until = length > 0 ? new Date(now.getTime() + length * 60_000) : null;

    await prisma.user.update({
        where: { id: userId },
        data: { bannedAt: now, banReason: reason.trim() || null, bannedUntil: until }
    });
    // Immediate, rather than only on their next sign-in.
    await dropSessions(userId);
    // Their agent sessions too: a running one holds a token that acted on
    // `/api/mcp` as them. Only here, not in every sign-out-everywhere, because
    // ending somebody's running work is what a ban means and a sign-out is not.
    await endAgentSessions(userId);
    // And their devices off the VPN, which a session ending does not reach.
    refreshVpnAccessLater();
    await recordAudit({
        actorId,
        action: until ? "user.suspend" : "user.ban",
        targetType: "user",
        targetId: userId,
        ...(until ? { metadata: { minutes: length, until: until.toISOString() } } : {})
    });
    return {};
}

export async function unbanUser(actorId: string, userId: string): Promise<{ error?: string }> {
    await prisma.user.update({
        where: { id: userId },
        data: { bannedAt: null, banReason: null, bannedUntil: null }
    });
    await recordAudit({ actorId, action: "user.unban", targetType: "user", targetId: userId });
    return {};
}

/**
 * Let back in everybody whose suspension has run out.
 *
 * A sweep rather than a check at sign-in, because "banned" is asked in fifteen
 * places and only one of them is a sign-in: an account whose suspension expired
 * should also be findable, mentionable and invitable again, and none of those
 * would notice a date. It is idempotent and cheap - the query names the rows it
 * would change - so running it twice at once costs nothing.
 *
 * Returns how many were let back in, which is what the job line says.
 */
export async function liftExpiredSuspensions(now = new Date()): Promise<number> {
    const due = await prisma.user.findMany({
        where: { bannedAt: { not: null }, bannedUntil: { not: null, lte: now } },
        select: { id: true }
    });
    if (due.length === 0) return 0;
    await prisma.user.updateMany({
        where: { id: { in: due.map((row) => row.id) } },
        data: { bannedAt: null, banReason: null, bannedUntil: null }
    });
    for (const row of due) {
        // Nobody did this: the clock did, which is what a null actor means.
        await recordAudit({
            actorId: null,
            action: "user.unsuspend",
            targetType: "user",
            targetId: row.id
        });
    }
    return due.length;
}

/** Grant or withdraw the administrator gate on operator surfaces. */
export async function setAdminAccess(
    actorId: string,
    userId: string,
    isAdmin: boolean
): Promise<{ error?: string }> {
    if (!isAdmin) {
        if (userId === actorId)
            return { error: (await readerWords("api"))("refusals.users.ownAdmin") };
        if (await wouldStrandInstance(userId))
            return { error: (await readerWords("api"))("refusals.users.lastAdmin") };
    }
    await prisma.user.update({ where: { id: userId }, data: { isAdmin } });
    // Administrators reach every device on the VPN; its policy names them.
    refreshVpnAccessLater();
    await recordAudit({
        actorId,
        action: isAdmin ? "user.promote" : "user.demote",
        targetType: "user",
        targetId: userId
    });
    return {};
}

/**
 * Mark an address or a number as verified, on somebody's word rather than on a
 * code they typed.
 *
 * The ordinary path is the person proving it themselves, and it stays the
 * ordinary path. This is for the cases that path cannot reach: an address on a
 * domain whose mail this instance cannot deliver to, a number in a country the
 * message never arrives in, an account made for somebody before they had either.
 * Without it the answer was to leave them permanently half-signed-up, or to have
 * them hand over a password so somebody else could do it as them.
 *
 * Recorded in the audit trail as what it is - an administrator asserting
 * something rather than a person proving it - because that is the difference
 * anybody later asking "how do we know this address is theirs" needs to see.
 *
 * A number that is not there at all cannot be marked: verifying nothing would
 * put an account into a state where a factor is confirmed and absent.
 */
export async function setContactVerified(
    actorId: string,
    userId: string,
    what: "email" | "phone",
    verified: boolean
): Promise<{ error?: string }> {
    if (what === "email") {
        await prisma.user.update({ where: { id: userId }, data: { emailVerified: verified } });
    } else {
        // The primary: the number codes go to and the directory shows.
        const phone = await prisma.userPhone.findFirst({
            where: { userId },
            select: { id: true },
            orderBy: [{ primary: "desc" }, { createdAt: "asc" }]
        });
        if (!phone) return { error: (await readerWords("api"))("refusals.users.noNumber") };
        await prisma.userPhone.update({
            where: { id: phone.id },
            // The code goes with it either way. One that is still outstanding
            // would let somebody finish a proof that has just been made
            // meaningless, and one left behind after a number is un-verified is
            // a half-open door.
            data: { verifiedAt: verified ? new Date() : null, codeHash: null, codeExpiresAt: null }
        });
    }
    await recordAudit({
        actorId,
        action: verified ? `user.${what}.verify` : `user.${what}.unverify`,
        targetType: "user",
        targetId: userId
    });
    return {};
}

/**
 * Put a user on exactly one role. The directory offers a single role per person
 * because that is how invites hand them out; a bespoke set of several is a
 * policy attachment, which lives on its own page.
 */
export async function setUserRole(
    actorId: string,
    userId: string,
    roleName: string
): Promise<{ error?: string }> {
    const role = await prisma.role.findUnique({ where: { name: roleName }, select: { id: true } });
    if (!role) return { error: (await readerWords("admin"))("roles.errors.unknownRole") };
    await prisma.$transaction([
        prisma.userRole.deleteMany({ where: { userId } }),
        prisma.userRole.create({ data: { userId, roleId: role.id } })
    ]);
    refreshVpnAccessLater();
    // Their sessions stay: changing somebody's role is not a reason to sign them out.
    // Only what the role reaches is re-decided, and this is what carries that to the
    // guards already serving them.
    await markPrincipalsMoved([userId]);
    // A role is how somebody gets chat, and a friendship made before they had it is
    // owed a conversation from the moment they do. Opened here rather than waiting
    // for one of the two to go looking for the other in a picker, and best-effort
    // inside: a chat that cannot be reached must not fail the role change.
    const { openMissingFriendDms } = await import("@/lib/friends-service");
    await openMissingFriendDms(userId);
    await recordAudit({
        actorId,
        action: "user.role",
        targetType: "user",
        targetId: userId,
        metadata: { role: roleName }
    });
    return {};
}

/** Impose (or lift) the network limits on an account. */
export async function setUserLimits(
    actorId: string,
    userId: string,
    rules: AccessRulesInput
): Promise<{ error?: string }> {
    await updateEnforcedRules(userId, actorId, rules);
    // A limit that only applies to the next sign-in is not a limit: the sessions
    // already open were opened from wherever they were opened. But only the ones
    // the new rules actually turn away end here - restricting an account to the
    // office is not a reason to sign it out of the office.
    const ended = await revokeSessionsRefusedByRules(userId);
    // A service behind a Polaris login is guarded offline from a signed token, so
    // the new limits have to reach those guards whether or not a session ended.
    await markPrincipalsMoved([userId]);
    await recordAudit({
        actorId,
        action: "user.limits",
        targetType: "user",
        targetId: userId,
        metadata: {
            cidrs: rules.allowedCidrs.length,
            countries: rules.allowedCountries.length,
            continents: rules.allowedContinents.length,
            groups: rules.groupIds.length,
            sessionsEnded: ended
        }
    });
    return {};
}

/** Sign a user out everywhere. */
export async function revokeUserSessions(
    actorId: string,
    userId: string
): Promise<{ error?: string }> {
    const count = await dropSessions(userId);
    await recordAudit({
        actorId,
        action: "user.sessions.revoke",
        targetType: "user",
        targetId: userId
    });
    // Told to the account it happened to, not to the operator who did it. Being
    // signed out of everything by somebody else is the owner's news.
    await notifySessionsClosed({
        userId,
        count,
        reason: "An administrator signed your account out everywhere."
    });
    return {};
}

/**
 * End one of somebody else's sessions and leave the rest alone. An operator who
 * can only sign an account out everywhere has to lock its owner out of the
 * machine they are working on in order to close the one they do not recognize.
 *
 * Scoped by account as well as by session, so a mismatched pair ends nothing
 * rather than ending a stranger's session.
 */
export async function revokeSessionForUser(
    actorId: string,
    userId: string,
    sessionId: string
): Promise<{ error?: string }> {
    const result = await prisma.session.deleteMany({ where: { id: sessionId, userId } });
    if (result.count > 0)
        await import("@/lib/chat/e2ee/device-handover")
            .then((handover) => handover.sessionsEnded(userId))
            .catch(() => undefined);
    if (result.count === 0)
        return { error: (await readerWords("api"))("refusals.users.sessionEnded") };
    await recordAudit({
        actorId,
        action: "user.session.revoke",
        targetType: "session",
        targetId: sessionId,
        metadata: { userId }
    });
    await notifySessionsClosed({
        userId,
        count: result.count,
        reason: "An administrator ended one of your sessions."
    });
    return {};
}

/** End one of somebody's command-line sign-ins - the same safety valve as
 *  ending one of their sessions, and told to them the same way. */
export async function revokeDeviceSessionForUser(
    actorId: string,
    userId: string,
    keyId: string
): Promise<{ error?: string }> {
    if (!(await revokeDeviceSession(userId, keyId))) {
        return { error: (await readerWords("api"))("refusals.users.sessionEnded") };
    }
    await recordAudit({
        actorId,
        action: "user.cli.revoke",
        targetType: "apiKey",
        targetId: keyId,
        metadata: { userId }
    });
    await notifySessionsClosed({
        userId,
        count: 1,
        reason: "An administrator signed out one of your command-line sign-ins."
    });
    return {};
}

/**
 * Delete an account and everything that hangs off it. Irreversible, and it takes
 * the user's connections, deployments and shares with it, so the caller confirms
 * first; the guards here only stop the two deletions nobody can undo their way
 * out of - your own account, and the last administrator.
 */
export async function deleteUser(actorId: string, userId: string): Promise<{ error?: string }> {
    if (userId === actorId)
        return { error: (await readerWords("api"))("refusals.users.deleteSelf") };
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
    if (!target) return { error: (await readerWords("drive"))("errors.userNotFound") };
    if (await wouldStrandInstance(userId))
        return { error: (await readerWords("api"))("refusals.users.lastAdmin") };

    // Apps' per-account settings, by their scope prefix rather than by app.
    await prisma.setting.deleteMany({ where: { userId, scope: { startsWith: "app-account:" } } });
    // Their face and their banner, before the rows that say where those are
    // cascade away with the account. A cascade takes rows, not bytes, so without
    // this a deleted person's photo stays on the disk with nothing left anywhere
    // that knows it is there.
    const leftBehind = await discardAvatars("user", userId);
    // And their own drive, for the same reason and with the same rule: a storage
    // that is away is named in the log rather than allowed to refuse a deletion.
    const driveLeft = await discardPersonalDrive(userId);
    if (driveLeft) leftBehind.push(driveLeft);
    await (await import("@/lib/cloud-servers-host")).handOverOrgCloudAccounts(userId);
    await (await import("@/lib/notifications/app-channels")).forgetAppNotificationSettings(userId);
    // Said before the row that would say it goes, or the services they were signed in to
    // would go on taking their sign-in.
    await rememberGone(userId);
    await prisma.user.delete({ where: { id: userId } });
    // What was lent to them, and what they had lent of everything that went
    // with the account by cascade: neither is a foreign key.
    await forgetPrincipal("user", userId);
    await prisma.resourceScope.deleteMany({
        where: { principalType: "user", principalId: userId }
    });
    await sweepOrphanGrants();
    refreshVpnAccessLater();
    await recordAudit({
        actorId,
        action: "user.delete",
        targetType: "user",
        targetId: userId,
        // Named when the storage would not give a photo up - a NAS that is away,
        // a connection that has been removed. Nothing retries, so the log is
        // where an operator finds out at all.
        metadata: { email: target.email, ...(leftBehind.length > 0 ? { leftBehind } : {}) }
    });
    return {};
}

/** The figures above the directory: how many accounts, and of what kind. */
export interface DirectoryCounts {
    total: number;
    admins: number;
    limited: number;
    banned: number;
    /** Accounts with a session used in the last day. */
    activeToday: number;
    /** Accounts made in the last 30 days. */
    newThisMonth: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Each figure is a count in the database, so it costs the same at ten accounts or ten million. */
export async function directoryCounts(now = Date.now()): Promise<DirectoryCounts> {
    const since = new Date(now - DAY_MS);
    const [total, admins, limited, banned, active, newThisMonth] = await Promise.all([
        prisma.user.count(),
        prisma.user.count({ where: directoryWhere("admins", "") }),
        prisma.user.count({ where: directoryWhere("limited", "") }),
        prisma.user.count({ where: directoryWhere("banned", "") }),
        prisma.$queryRaw<{ count: bigint }[]>`
            SELECT COUNT(DISTINCT "userId") AS count FROM "SessionState" WHERE "lastSeenAt" >= ${since}`,
        prisma.user.count({ where: { createdAt: { gte: new Date(now - 30 * DAY_MS) } } })
    ]);
    return {
        total,
        admins,
        limited,
        banned,
        activeToday: Number(active[0]?.count ?? 0),
        newThisMonth
    };
}
