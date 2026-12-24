/**
 * Drive access-control lists. A connection is owned by one user, but its owner
 * (or an admin) can grant other users and groups access to specific subtrees with
 * a chosen set of Drive verbs. This module persists those grants and, crucially,
 * resolves the per-request decision: given a user, a connection, a path, and a
 * verb, may it proceed?
 *
 * The decision composes three inputs into the pure engine from @polaris/core:
 *   1. Ownership - the connection's owner (and any admin) is always allowed.
 *   2. ACL rows for the user and their groups, as subtree-scoped statements.
 *   3. Policy statements attached to the user/groups/roles (so an admin can write
 *      a broad drive policy), which may allow or explicitly deny.
 * A user's global role permissions (e.g. "drive.read") are deliberately excluded
 * here: they gate whether Drive is usable at all, not which connections a user
 * may read, so cross-connection isolation holds by default.
 */

import { prisma } from "@polaris/db";
import { DriveGrantRefused } from "@/lib/drive/grant-refusal";
import { encodeLater, type Reach } from "@/lib/drive/grant-reach";
import { getUserGroupIds, resolvePrincipalPolicyStatements } from "@polaris/auth";
import {
    assertPrincipalAllowed,
    connectionGovernor,
    orgsBlockingRequester,
    requesterAllowed,
    rosterOrgIds
} from "@/lib/external-sharing";
import {
    DRIVE_ACTIONS,
    DRIVE_GRANT_NOTE_MAX,
    DRIVE_PRINCIPAL_TYPES,
    driveResource,
    driveResourcePatterns,
    evaluateStatements,
    normalizeRelPath,
    type AuthzDecision,
    type DriveAction,
    type DrivePrincipalType,
    type PolicyStatement
} from "@polaris/core";

/** A stored ACL grant, with its verbs decoded. */
export interface DriveAclRow {
    id: string;
    path: string;
    principalType: string;
    principalId: string;
    actions: DriveAction[];
    effect: "allow" | "deny";
    /** When it stops applying; null is indefinite. */
    expiresAt: Date | null;
    /** What the sender wanted the recipient to know. */
    note: string | null;
}

/**
 * The rows that still apply, for a set of principals.
 *
 * A grant with a date on it is over when that date passes: nothing sweeps the
 * table, so every read has to say so. Written once here because getting it wrong
 * anywhere means a share that was given until Friday still opens on Monday.
 */
export function liveGrants(principals: Array<{ principalType: string; principalId: string }>) {
    return {
        OR: principals,
        AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }]
    };
}

/**
 * Every principal a grant can reach this account through: themselves, each group
 * they are in, and each organization whose roster they are fully on.
 *
 * An organization is read live from its roster, so joining one gives its shares
 * and leaving one takes them away on the next request - nothing is copied per
 * person. A guest or a suspended member is not on the roster for this purpose.
 */
export async function driveGrantPrincipals(
    userId: string
): Promise<Array<{ principalType: string; principalId: string }>> {
    const [groupIds, orgIds] = await Promise.all([getUserGroupIds(userId), rosterOrgIds(userId)]);
    return [
        { principalType: "user", principalId: userId },
        ...groupIds.map((id) => ({ principalType: "group", principalId: id })),
        ...orgIds.map((id) => ({ principalType: "org", principalId: id }))
    ];
}

/** Decode a stored actions JSON string into known Drive verbs (drops unknowns). */
function parseActions(raw: string): DriveAction[] {
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (value): value is DriveAction =>
                typeof value === "string" && (DRIVE_ACTIONS as readonly string[]).includes(value)
        );
    } catch {
        return [];
    }
}

/** Every ACL grant defined on a connection, for the owner's management UI. */
export async function listDriveAcls(connectionId: string): Promise<DriveAclRow[]> {
    const rows = await prisma.driveAcl.findMany({
        where: { connectionId },
        orderBy: { createdAt: "asc" },
        select: {
            id: true,
            path: true,
            principalType: true,
            principalId: true,
            actions: true,
            effect: true,
            expiresAt: true,
            note: true
        }
    });
    return rows.map((row) => ({
        id: row.id,
        path: row.path,
        principalType: row.principalType,
        principalId: row.principalId,
        actions: parseActions(row.actions),
        effect: row.effect === "deny" ? "deny" : "allow",
        expiresAt: row.expiresAt,
        note: row.note
    }));
}

/**
 * Whether the principal a grant names is a real account or group.
 *
 * A grant is written from an id the browser sent, and an id that names nobody
 * makes a row that can never be read back as a person: it shows up in the
 * owner's own list of who can reach their files as "someone who is no longer
 * here", which is indistinguishable from an account that was actually deleted.
 */
async function principalExists(type: DrivePrincipalType, id: string): Promise<boolean> {
    if (!id) return false;
    const found =
        type === "group"
            ? await prisma.group.findUnique({ where: { id }, select: { id: true } })
            : type === "org"
              ? await prisma.organization.findUnique({ where: { id }, select: { id: true } })
              : await prisma.user.findUnique({ where: { id }, select: { id: true } });
    return found !== null;
}

interface DriveGrant {
    connectionId: string;
    path: string;
    principalType: DrivePrincipalType;
    principalId: string;
    actions: DriveAction[];
    effect: "allow" | "deny";
    createdById: string;
    /** When it should stop applying. Null is indefinite; absent keeps whatever
     *  the grant being replaced already had, unless that date has already passed
     *  - see `setDriveAcl`. */
    expiresAt?: Date | null;
    /** A line for the recipient, shown beside the item in their shared list.
     *  Absent keeps the existing one, the way the date does. */
    note?: string | null;
    /** What the person still holds once `expiresAt` has passed. Absent is nothing:
     *  a rule somebody writes replaces all of what was there. */
    later?: readonly Reach[];
}

/** The transaction a grant is written in. */
type GrantTx = Pick<typeof prisma, "driveAcl" | "$executeRaw">;

/**
 * Hold one (connection, path, principal) until the transaction ends. Every write
 * of a grant takes it, so a rule read after it is the rule that gets replaced.
 */
export async function lockDriveGrant(
    tx: GrantTx,
    grant: {
        readonly connectionId: string;
        readonly path: string;
        readonly principalType: string;
        readonly principalId: string;
    }
): Promise<void> {
    const key = [
        "polaris.drive.acl",
        grant.connectionId,
        grant.principalType,
        grant.principalId,
        normalizeRelPath(grant.path)
    ].join(":");
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/**
 * Create or replace a grant for one (path, principal) pair on a connection. `tx` is
 * the transaction it is written in, when it has to stand or fall with another row.
 */
export async function setDriveAcl(input: DriveGrant, tx?: GrantTx): Promise<void> {
    const path = normalizeRelPath(input.path);
    const actions = input.actions.filter((action) =>
        (DRIVE_ACTIONS as readonly string[]).includes(action)
    );
    if (actions.length === 0) throw new DriveGrantRefused("noAction");
    if (!(DRIVE_PRINCIPAL_TYPES as readonly string[]).includes(input.principalType)) {
        throw new DriveGrantRefused("noPrincipal");
    }
    if (!(await principalExists(input.principalType, input.principalId))) {
        throw new DriveGrantRefused("principalGone");
    }
    // The owning organization's external sharing level, asked where every grant is
    // written so no screen can go around it. Only an allow is refused: a deny only
    // ever narrows, and an organization must always be able to say no.
    if (input.effect === "allow") {
        await assertPrincipalAllowed(input.connectionId, {
            type: input.principalType,
            id: input.principalId
        });
    }
    const note = input.note === undefined ? undefined : input.note?.trim() || null;
    if (note && note.length > DRIVE_GRANT_NOTE_MAX) throw new DriveGrantRefused("noteTooLong");
    const write = (db: GrantTx) => writeGrantRow(db, { ...input, path, actions, note });
    await (tx ? write(tx) : prisma.$transaction(write));
}

/** Write a checked grant over whatever row holds its key. */
async function writeGrantRow(db: GrantTx, input: DriveGrant): Promise<void> {
    const { path, actions } = input;
    await lockDriveGrant(db, input);
    // One grant per (connection, path, principal): replace any existing row rather
    // than stacking duplicates that would be confusing to reason about.
    const existing = await db.driveAcl.findFirst({
        where: {
            connectionId: input.connectionId,
            path,
            principalType: input.principalType,
            principalId: input.principalId
        },
        select: { id: true, expiresAt: true, note: true }
    });
    // A date that has already passed is not a promise worth carrying forward: the
    // row it is on grants nothing, so re-granting to that person from a screen
    // that never asked about the date would write the lapse straight back and the
    // access given would do nothing at all. Only a date still ahead is kept.
    const standing =
        existing?.expiresAt && existing.expiresAt.getTime() > Date.now()
            ? existing.expiresAt
            : null;
    const data = {
        connectionId: input.connectionId,
        path,
        principalType: input.principalType,
        principalId: input.principalId,
        actions: JSON.stringify(actions),
        effect: input.effect,
        createdById: input.createdById,
        // Only what the caller actually said. Changing what somebody may do with
        // a folder from a screen that never asked about the date must not turn a
        // share given until Friday into one that never lapses.
        expiresAt: input.expiresAt === undefined ? standing : input.expiresAt,
        note: input.note === undefined ? (existing?.note ?? null) : input.note,
        later: encodeLater(input.later ?? [])
    };
    if (existing) {
        await db.driveAcl.update({ where: { id: existing.id }, data });
    } else {
        await db.driveAcl.create({ data });
    }
}

/** Remove an ACL grant, scoped to its connection. */
export async function removeDriveAcl(connectionId: string, aclId: string): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const row = await tx.driveAcl.findFirst({
            where: { id: aclId, connectionId },
            select: { path: true, principalType: true, principalId: true }
        });
        if (!row) return;
        await lockDriveGrant(tx, { connectionId, ...row });
        await tx.driveAcl.deleteMany({ where: { id: aclId, connectionId } });
    });
}

/**
 * Compile a user's ACL rows on a connection into engine statements.
 *
 * `dropAllows` is the owning organization's external sharing level shutting this
 * reader out: what they were granted stops working, while every deny that names
 * them still applies. The rows are not touched, so loosening the level brings the
 * access back as it was. `driveDecider` does the same to what policies allow.
 */
async function aclStatements(
    userId: string,
    connectionId: string,
    dropAllows: boolean
): Promise<PolicyStatement[]> {
    const principals = await driveGrantPrincipals(userId);
    const rows = await prisma.driveAcl.findMany({
        where: {
            connectionId,
            ...(dropAllows ? { effect: "deny" } : {}),
            ...liveGrants(principals)
        },
        select: { path: true, actions: true, effect: true }
    });
    return rows.map((row) => ({
        effect: row.effect === "deny" ? ("deny" as const) : ("allow" as const),
        actions: parseActions(row.actions).map((action) => `drive.${action}`),
        resources: driveResourcePatterns(connectionId, row.path)
    }));
}

/**
 * Resolve whether a user may perform a Drive verb on a path in a connection.
 * Admins and the connection owner are always allowed; everyone else is decided by
 * ACL and policy statements with deny-by-default and explicit-deny-override.
 */
export async function resolveDriveDecision(
    userId: string,
    connectionId: string,
    path: string,
    action: DriveAction
): Promise<AuthzDecision> {
    return (await driveDecider(userId, connectionId))(path, action);
}

/**
 * `resolveDriveDecision` for many paths: the reader, the connection and the
 * statements that apply are read once, and each path is then decided without
 * another query. A list of a hundred files is four reads, not four hundred.
 */
export async function driveDecider(
    userId: string,
    connectionId: string
): Promise<(path: string, action: DriveAction) => Promise<AuthzDecision>> {
    const [user, connection] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { isAdmin: true } }),
        prisma.storageConnection.findUnique({
            where: { id: connectionId },
            select: { ownerId: true, orgId: true }
        })
    ]);
    if (!connection) return async () => "implicit-deny";
    if (user?.isAdmin || connection.ownerId === userId) return async () => "allow";

    // An organization's Drive answers to the organization's sharing level. Asked
    // per request and never kept across them, so a tightened level is felt on the
    // next call. The roster itself is never shut out by it.
    const governor = connection.orgId ? await connectionGovernor(connectionId) : null;
    const dropAllows = governor
        ? !(await requesterAllowed(governor.orgId, governor.level, userId))
        : false;

    const [acls, policies] = await Promise.all([
        aclStatements(userId, connectionId, dropAllows),
        resolvePrincipalPolicyStatements(userId)
    ]);
    const statements = [
        ...acls,
        ...(dropAllows ? policies.filter((one) => one.effect === "deny") : policies)
    ];
    return async (path, action) =>
        evaluateStatements(
            statements,
            `drive.${action}`,
            driveResource(connectionId, normalizeRelPath(path))
        );
}

/** True if the user may perform the verb (convenience over resolveDriveDecision). */
export async function canAccessDrive(
    userId: string,
    connectionId: string,
    path: string,
    action: DriveAction
): Promise<boolean> {
    return (await resolveDriveDecision(userId, connectionId, path, action)) === "allow";
}

/**
 * The shallowest path a user was actually given on a connection, or null.
 *
 * What somebody was given is a folder, not a storage: opening its root would
 * refuse them, and a location in the rail that refuses whoever clicks it is
 * worse than no location at all. This is where such a location opens.
 */
export async function grantedRootPath(
    userId: string,
    connectionId: string
): Promise<string | null> {
    const principals = await driveGrantPrincipals(userId);
    const rows = await prisma.driveAcl.findMany({
        where: { connectionId, effect: "allow", ...liveGrants(principals) },
        select: { path: true }
    });
    if (rows.length === 0) return null;
    // Shallowest wins: somebody holding both a folder and something inside it
    // should land on the folder.
    return (
        rows
            .map((row) => row.path)
            .sort((a, b) => a.split("/").length - b.split("/").length || a.length - b.length)[0] ??
        null
    );
}

/** Connection ids (beyond those they own) a user has an allow ACL on. */
export async function grantedConnectionIds(userId: string): Promise<string[]> {
    const principals = await driveGrantPrincipals(userId);
    const rows = await prisma.driveAcl.findMany({
        where: { effect: "allow", ...liveGrants(principals) },
        select: { connectionId: true, connection: { select: { orgId: true } } }
    });
    // What an organization's sharing level shuts this account out of is not a
    // location worth offering: opening it would only refuse them.
    const blocking = await orgsBlockingRequester(
        userId,
        rows.map((row) => row.connection.orgId).filter((id): id is string => id !== null)
    );
    return [
        ...new Set(
            rows
                .filter((row) => !row.connection.orgId || !blocking.has(row.connection.orgId))
                .map((row) => row.connectionId)
        )
    ];
}
