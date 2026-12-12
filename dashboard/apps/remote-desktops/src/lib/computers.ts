/**
 * Remote desktops' data: the computers, who may open each one, and the
 * connection log. Every function takes a caller the actions already checked
 * for the app's permission; what each one may see beyond that is decided here.
 *
 * - `remote-desktops.manage` sees, edits, shares and opens every computer.
 * - `remote-desktops.use` sees and opens the computers shared with them (an
 *   AccessGrant on `remote-desktops.computer`, to them, a team or a role).
 *
 * A computer is reached Direct or through a network path (lib/networks.ts):
 * the reader's own path for it when they set one, else the computer's.
 *
 * Sign-ins: a computer may carry one shared sign-in an administrator set
 * (everybody who opens it uses it), and otherwise each person may keep their
 * own (`RemoteSavedLogin`), which nobody else can read or use. The shared one
 * wins when both exist - the split Devolutions Remote Desktop Manager and
 * Guacamole converged on: credentials on the entry for everyone, or personal
 * credentials per user. Both are sealed under the instance master key.
 *
 * Server-only.
 */

import "./share-subjects";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { RemoteRefusal } from "./outcome";
import * as networks from "./networks";
import { hasOrgPermission } from "@polaris/core";
import { currentShelf, managesIn, orgPermissions, ROLE_REACHES, type Shelf } from "./access";
import { computerKey } from "../model/rdp-file";
import {
    MAX_SHARED,
    computerOrder,
    computerWhere,
    cursorValues,
    decodeCursor,
    effectiveQuery,
    encodeCursor,
    keysetAfter
} from "./computer-query";
import { ALL_GROUPS, NO_GROUP } from "../model/groups";
import { groupScope } from "./groups";
import { PATH_KIND_AVAILABLE, type PathKind } from "../model/networks";
import { isSessionReason, meshAddress, type ReachState, type SessionReason } from "../model/reach";
import {
    COMPUTER_SUBJECT,
    CONNECT_CAPABILITY,
    DEFAULT_PORTS,
    computerQuerySchema,
    type ComputerCard,
    type ComputerPage,
    type ComputerQuery,
    type ComputerInput,
    type ComputerSettings,
    type Outcome,
    type Protocol,
    type SavedLoginInput,
    type SessionRow,
    type SessionStart,
    ALIVE_STALE_MS,
    STARTED_STALE_MS
} from "../model/computers";

type SessionUser = Awaited<ReturnType<typeof host.session.requireUser>>;

/** One page of the computer list; the rest load on request. */
const LIST_PAGE = 50;
const LOG_PAGE = 50;

const CARD_FIELDS = {
    id: true,
    name: true,
    protocol: true,
    description: true,
    username: true,
    encryptedSecret: true,
    lastUsedAt: true,
    host: true,
    port: true,
    pathId: true,
    groupId: true,
    reachState: true,
    reachCheckedAt: true,
    path: { select: { id: true, name: true } }
} as const;

const SETTINGS_FIELDS = {
    ...CARD_FIELDS,
    host: true,
    port: true,
    domain: true,
    serverId: true,
    orgId: true
} as const;

type CardRow = {
    id: string;
    name: string;
    protocol: string;
    description: string;
    username: string;
    encryptedSecret: Uint8Array | null;
    lastUsedAt: Date | null;
    host: string;
    port: number;
    pathId: string | null;
    groupId: string | null;
    reachState: string | null;
    reachCheckedAt: Date | null;
    path: { id: string; name: string } | null;
};

/** This reader's own way to a computer, when they set one. */
type RouteRow = {
    reachState: string | null;
    reachCheckedAt: Date | null;
    path: { id: string; name: string };
};

/** `host`, or `host:port` when it listens somewhere other than its protocol's own port. */
function address(row: CardRow): string {
    if (!row.host) return "";
    const protocol = row.protocol as Protocol;
    if (!row.port || row.port === DEFAULT_PORTS[protocol]) return row.host;
    return row.host.includes(":") ? `[${row.host}]:${row.port}` : `${row.host}:${row.port}`;
}

/** The address is an administrator's to see, so it is left off everyone else's card. */
function card(
    row: CardRow,
    manager = true,
    route?: RouteRow,
    saved = false,
    connectable = true
): ComputerCard {
    const way = route ?? row;
    return {
        ...(manager ? { address: address(row) } : {}),
        connectable,
        id: row.id,
        name: row.name,
        protocol: row.protocol as Protocol,
        description: row.description,
        // A user name with no password still asks for one when connecting.
        storedSignIn: row.protocol === "ssh" || row.encryptedSecret !== null || saved,
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
        groupId: row.groupId,
        via: way.path ? { id: way.path.id, name: way.path.name, own: Boolean(route) } : null,
        reach: row.protocol === "ssh" ? null : networks.readReach(way.reachState),
        reachCheckedAt: row.protocol === "ssh" ? null : (way.reachCheckedAt?.toISOString() ?? null)
    };
}

/** This reader's own ways to these computers, by computer. One query. */
async function routesFor(userId: string, ids: readonly string[]): Promise<Map<string, RouteRow>> {
    if (ids.length === 0) return new Map();
    const rows = await prisma.remoteComputerRoute.findMany({
        where: { userId, computerId: { in: [...ids] } },
        select: {
            computerId: true,
            reachState: true,
            reachCheckedAt: true,
            path: { select: { id: true, name: true } }
        }
    });
    return new Map(rows.map((row) => [row.computerId, row]));
}

/** Which of these computers this person has a sign-in of their own saved for. */
async function savedFor(userId: string, computerIds: readonly string[]): Promise<Set<string>> {
    if (computerIds.length === 0) return new Set();
    const rows = await prisma.remoteSavedLogin.findMany({
        where: { userId, computerId: { in: [...computerIds] } },
        select: { computerId: true }
    });
    return new Set(rows.map((row) => row.computerId));
}

/**
 * A saved sign-in's own entry in the connection log, so the log says who kept
 * or dropped one and when, beside the sessions that used it.
 */
async function logLoginEvent(
    user: SessionUser,
    computer: { id: string; name: string; protocol: string; orgId: string | null },
    event: "loginSaved" | "loginForgotten"
): Promise<void> {
    const now = new Date();
    await prisma.remoteDesktopSession.create({
        data: {
            orgId: computer.orgId,
            computerId: computer.id,
            computerName: computer.name,
            userId: user.id,
            protocol: computer.protocol,
            requestedAt: now,
            endedAt: now,
            outcome: event
        },
        select: { id: true }
    });
    await host.auditService.recordAudit({
        actorId: user.id,
        action:
            event === "loginSaved" ? "remote-desktops.login.save" : "remote-desktops.login.forget",
        targetType: "RemoteComputer",
        targetId: computer.id
    });
}

/** The organization a computer belongs to (null: personal); undefined when there is no such computer. */
async function computerOrg(id: string): Promise<string | null | undefined> {
    const row = await prisma.remoteComputer.findUnique({ where: { id }, select: { orgId: true } });
    return row ? (row.orgId ?? null) : undefined;
}

/** Refused, as not found, unless the caller manages this computer in the organization it belongs to. */
async function assertManages(user: SessionUser, id: string): Promise<void> {
    const orgId = await computerOrg(id);
    if (orgId === undefined || !(await managesIn(user, orgId)))
        throw new RemoteRefusal("errors.notFound");
}

/**
 * One page of the computers this person may open: filtered, ordered and cut in
 * the database, the next page continuing after the last row by its sort keys.
 */
export async function listComputers(
    user: SessionUser,
    asked: ComputerQuery = computerQuerySchema.parse({})
): Promise<ComputerPage> {
    const shelf = await currentShelf(user);
    const manager = shelf.manager;
    const query = effectiveQuery(asked, manager);
    // A member whose role sees every computer on the shelf is listed all of
    // them, like a manager; anybody else only what is shared with them.
    const needsShared = !shelf.seesAll || query.access === "shared";
    // On the personal shelf, the computers organizations handed to this person
    // while they are not on its roster (outside collaborators) are listed too.
    const granted =
        needsShared || !shelf.connects || shelf.orgId === null
            ? [...(await host.accessGrants.grantedSubjects(user.id, COMPUTER_SUBJECT)).keys()]
            : [];
    const guestIds =
        shelf.orgId === null && granted.length > 0
            ? await host.accessGrants.outsideGrantedIds(
                  user.id,
                  COMPUTER_SUBJECT,
                  granted.slice(0, MAX_SHARED)
              )
            : [];
    // A share taken back takes this person's saved sign-in for it with it (this shelf's only).
    if (!shelf.seesAll && !query.cursor) {
        await prisma.remoteSavedLogin.deleteMany({
            where: {
                userId: user.id,
                computerId: { notIn: granted },
                computer: { orgId: shelf.orgId }
            }
        });
    }
    const sharedIds = granted.slice(0, MAX_SHARED);
    if (needsShared && sharedIds.length === 0) return { computers: [], manager, next: null };
    const grantedSet = new Set(sharedIds);
    const guestSet = new Set(guestIds);
    // A chosen group is the group and the ones inside it; one that is not on this shelf matches nothing.
    const groupIds =
        query.group === ALL_GROUPS || query.group === NO_GROUP
            ? null
            : await groupScope(shelf.orgId, query.group);
    if (groupIds && groupIds.length === 0) return { computers: [], manager, next: null };
    const where = computerWhere(query, {
        manager,
        seesAll: shelf.seesAll,
        guestIds,
        userId: user.id,
        orgId: shelf.orgId,
        sharedIds,
        groupIds
    });
    const after = query.cursor ? decodeCursor(query.cursor, query.sort, query.direction) : null;
    if (after)
        where.AND = [
            ...((where.AND as unknown[] | undefined) ?? []),
            keysetAfter(query.sort, query.direction, after)
        ];
    const rows = (await prisma.remoteComputer.findMany({
        where,
        select: CARD_FIELDS,
        orderBy: computerOrder(query.sort, query.direction),
        take: LIST_PAGE + 1
    } as Parameters<typeof prisma.remoteComputer.findMany>[0])) as unknown as CardRow[];
    const page = rows.slice(0, LIST_PAGE);
    const last = page.at(-1);
    const next =
        rows.length > LIST_PAGE && last
            ? encodeCursor(query.sort, query.direction, cursorValues(query.sort, last))
            : null;
    const ids = page.map((row) => row.id);
    const [routes, saved] = await Promise.all([routesFor(user.id, ids), savedFor(user.id, ids)]);
    return {
        // Opened by whoever manages the shelf, holds a role that opens every
        // computer on it, or was given this one; the rest see it and are told why not.
        computers: page.map((row) => {
            const guest = guestSet.has(row.id);
            const shown = card(
                row,
                manager && !guest,
                routes.get(row.id),
                saved.has(row.id),
                manager || shelf.connects || grantedSet.has(row.id)
            );
            return guest ? { ...shown, guest } : shown;
        }),
        manager,
        next
    };
}

/** Whether this person may open this computer right now. */
export async function mayConnect(user: SessionUser, computerId: string): Promise<boolean> {
    const orgId = await computerOrg(computerId);
    if (orgId === undefined) return false;
    if (await managesIn(user, orgId)) return true;
    // The same rules the list draws its Connect button from (`currentShelf`):
    // the member's role in the organization, or a live share of this computer.
    const permissions = orgId ? await orgPermissions(user, orgId) : null;
    if (
        permissions &&
        ROLE_REACHES.connect.some((permission) => hasOrgPermission(permissions, permission))
    )
        return true;
    const grants = await host.accessGrants.liveGrants(user.id, COMPUTER_SUBJECT, computerId);
    if (!grants.some((grant) => grant.capability === CONNECT_CAPABILITY)) return false;
    if (orgId === null || permissions !== null) return true;
    // Off the roster, only a share given to this person by name opens it (an
    // outside collaborator); one given to a team or a role stopped with
    // membership. Asked of the dashboard's own check, read now.
    const verdict = await host.accessGrants.orgResourceAccess(
        user,
        COMPUTER_SUBJECT,
        computerId,
        orgId,
        CONNECT_CAPABILITY,
        ROLE_REACHES.connect
    );
    return verdict.allowed;
}

/** One computer's settings for the edit form; for those who manage it in its organization. */
export async function computerSettings(user: SessionUser, id: string): Promise<ComputerSettings> {
    await assertManages(user, id);
    const row = await prisma.remoteComputer.findUnique({ where: { id }, select: SETTINGS_FIELDS });
    if (!row) throw new RemoteRefusal("errors.notFound");
    const route = (await routesFor(user.id, [id])).get(id);
    return {
        ...card(row, true, route),
        ownPathId: route?.path.id ?? null,
        host: row.host,
        port: row.port,
        domain: row.domain,
        username: row.username,
        hasPassword: row.encryptedSecret !== null,
        serverId: row.serverId,
        pathId: row.pathId
    };
}

/**
 * Whether this person reaches a computer now, the way their sessions travel:
 * the gateway makes the same dial a session would and closes it. The verdict
 * is kept where it belongs (their own way, or the computer's) for the list.
 * Null when the gateway could not be asked.
 */
export async function checkReach(
    user: SessionUser,
    computerId: string
): Promise<{ reach: ReachState | null; checkedAt: string }> {
    if (!(await mayConnect(user, computerId))) throw new RemoteRefusal("errors.notFound");
    const row = await prisma.remoteComputer.findUnique({
        where: { id: computerId },
        select: { id: true, protocol: true, host: true, port: true, pathId: true }
    });
    if (!row) throw new RemoteRefusal("errors.notFound");
    if (row.protocol === "ssh") return { reach: null, checkedAt: new Date().toISOString() };
    const { path, own } = await networks.travelFor(user, row);
    const answer = await host.remoteDesktopsHost.probeRemoteDesktop(
        { host: row.host, port: row.port },
        path
    );
    const now = new Date();
    const reach = networks.readReach(answer?.reason);
    if (reach) {
        const data = { reachState: reach, reachCheckedAt: now };
        if (own)
            await prisma.remoteComputerRoute.updateMany({
                where: { userId: user.id, computerId },
                data
            });
        else
            await prisma.remoteComputer.updateMany({
                where: { id: computerId, pathId: row.pathId },
                data
            });
    }
    return { reach, checkedAt: now.toISOString() };
}

/** Add or change a computer. The password is sealed; empty keeps the saved one. */
export async function saveComputer(
    user: SessionUser,
    input: ComputerInput,
    opened?: Shelf
): Promise<ComputerCard> {
    if (input.id) await assertManages(user, input.id);
    // A new computer belongs to the shelf it was added on, for good.
    const shelf = input.id ? null : (opened ?? (await currentShelf(user)));
    if (shelf && !shelf.manager) throw new RemoteRefusal("errors.forbidden");
    const fields = {
        name: input.name,
        protocol: input.protocol,
        host: input.host,
        port: input.port,
        domain: input.domain,
        username: input.username,
        serverId: input.serverId,
        description: input.description,
        pathId: input.pathId ?? null
    };
    await networks.assertComputerPath(user, fields.pathId);
    const sealed =
        input.password.length > 0
            ? await host.remoteDesktopsHost.sealRemoteSecret(input.password)
            : null;
    const secret = sealed
        ? {
              encryptedSecret: Buffer.from(sealed.encryptedSecret),
              secretNonce: Buffer.from(sealed.secretNonce),
              secretKeyId: sealed.secretKeyId
          }
        : input.forgetPassword || input.protocol === "ssh"
          ? { encryptedSecret: null, secretNonce: null, secretKeyId: null }
          : {};
    if (input.id) {
        const exists = await prisma.remoteComputer.findUnique({
            where: { id: input.id },
            select: { id: true, host: true, port: true, pathId: true }
        });
        if (!exists) throw new RemoteRefusal("errors.notFound");
        // A different address or way in: the last check no longer stands.
        const moved =
            exists.host !== fields.host ||
            exists.port !== fields.port ||
            exists.pathId !== fields.pathId;
        const reset = moved ? { reachState: null, reachCheckedAt: null } : {};
        const row = await prisma.remoteComputer.update({
            where: { id: input.id },
            data: { ...fields, ...secret, ...reset },
            select: CARD_FIELDS
        });
        await host.auditService.recordAudit({
            actorId: user.id,
            action: "remote-desktops.computer.update",
            targetType: "RemoteComputer",
            targetId: row.id
        });
        return card(row, true, (await routesFor(user.id, [row.id])).get(row.id));
    }
    const row = await prisma.remoteComputer.create({
        data: { ...fields, ...secret, createdById: user.id, orgId: shelf?.orgId ?? null },
        select: CARD_FIELDS
    });
    await host.auditService.recordAudit({
        actorId: user.id,
        action: "remote-desktops.computer.create",
        targetType: "RemoteComputer",
        targetId: row.id
    });
    return card(row);
}

/**
 * Which of these computers are already here, by `computerKey` (address, port,
 * user). One query over the candidates' addresses, so it costs the same at ten
 * computers or ten thousand.
 */
export async function existingKeys(
    orgId: string | null,
    candidates: readonly { host: string; port: number; username: string }[]
): Promise<Set<string>> {
    const hosts = [...new Set(candidates.map((one) => one.host))].filter((one) => one.length > 0);
    if (hosts.length === 0) return new Set();
    // The open shelf's computers only: the same address in another workspace is not a duplicate here.
    const rows = await prisma.remoteComputer.findMany({
        where: { orgId, host: { in: hosts } },
        select: { host: true, port: true, username: true }
    });
    const wanted = new Set(candidates.map(computerKey));
    return new Set(rows.map(computerKey).filter((key) => wanted.has(key)));
}

/**
 * Add several new computers (an import). Each goes through `saveComputer`, the
 * one create path; one already here, or twice in the same import, is skipped.
 * One that fails does not stop the rest: its position comes back in `failed`.
 */
export async function importComputers(
    user: SessionUser,
    inputs: readonly ComputerInput[]
): Promise<{ created: ComputerCard[]; duplicates: number[]; failed: number[] }> {
    const shelf = await currentShelf(user);
    if (!shelf.manager) throw new RemoteRefusal("errors.forbidden");
    const seen = await existingKeys(shelf.orgId, inputs);
    const created: ComputerCard[] = [];
    const duplicates: number[] = [];
    const failed: number[] = [];
    for (const [index, input] of inputs.entries()) {
        // An SSH computer has no address of its own to be a duplicate by.
        const key = input.host ? computerKey(input) : null;
        if (key && seen.has(key)) {
            duplicates.push(index);
            continue;
        }
        if (key) seen.add(key);
        try {
            created.push(await saveComputer(user, { ...input, id: null }, shelf));
        } catch (caught) {
            console.error("polaris: an imported computer was not added:", caught);
            failed.push(index);
        }
    }
    return { created, duplicates, failed };
}

/** Remove a computer and every grant on it; its log stays, under its name. */
export async function removeComputer(user: SessionUser, id: string): Promise<void> {
    await assertManages(user, id);
    const removed = await prisma.$transaction(async (tx) => {
        const found = await tx.remoteComputer.findUnique({ where: { id }, select: { id: true } });
        if (!found) return false;
        // Everybody's saved sign-in for it goes too (the foreign key cascades as well).
        await tx.remoteSavedLogin.deleteMany({ where: { computerId: id } });
        await tx.remoteComputer.delete({ where: { id } });
        return true;
    });
    if (!removed) throw new RemoteRefusal("errors.notFound");
    await host.accessGrants.dropGrantsFor(COMPUTER_SUBJECT, id);
    await host.auditService.recordAudit({
        actorId: user.id,
        action: "remote-desktops.computer.delete",
        targetType: "RemoteComputer",
        targetId: id
    });
}

/** Remove several computers (a selection). One the caller does not manage, or that is gone, stops all of them up front. */
export async function removeComputers(user: SessionUser, ids: readonly string[]): Promise<number> {
    const unique = [...new Set(ids)];
    const rows = await prisma.remoteComputer.findMany({
        where: { id: { in: unique } },
        select: { id: true, orgId: true }
    });
    if (rows.length !== unique.length) throw new RemoteRefusal("errors.notFound");
    for (const orgId of new Set(rows.map((row) => row.orgId))) {
        if (!(await managesIn(user, orgId))) throw new RemoteRefusal("errors.notFound");
    }
    for (const row of rows) await removeComputer(user, row.id);
    return rows.length;
}

/**
 * Open a session: checked, logged, and for RDP and VNC a gateway ticket for
 * exactly this computer. The saved sign-in goes to this person's browser only
 * for the session it starts (the client signs in from there); nothing is
 * written to the page's storage.
 */
/** The connector states that mean a session through it cannot start. */
const CONNECTOR_DOWN = new Set([
    "off",
    "stopped",
    "needs-login",
    "needs-approval",
    "limited",
    "update"
]);

/** Whether a tailnet path's connector is down, by a reading that says so twice. */
async function connectorPlainlyDown(path: {
    readonly id: string;
    readonly config: unknown;
}): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
        const { state } = await host.remoteDesktopsHost.tailnetPathStatus(path, false);
        if (!CONNECTOR_DOWN.has(state)) return false;
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 750));
    }
    return true;
}

export async function startSession(
    user: SessionUser,
    computerId: string,
    options: { ask?: boolean } = {}
): Promise<SessionStart> {
    if (!(await mayConnect(user, computerId))) {
        // A share taken back takes this person's saved sign-in for it with it.
        await prisma.remoteSavedLogin.deleteMany({ where: { userId: user.id, computerId } });
        throw new RemoteRefusal("errors.notFound");
    }
    const row = await prisma.remoteComputer.findUnique({
        where: { id: computerId },
        select: { ...SETTINGS_FIELDS, secretNonce: true, secretKeyId: true }
    });
    if (!row) throw new RemoteRefusal("errors.notFound");
    // The way in is settled before anything is logged: a path this person may
    // not travel, or one that cannot carry a session here, is said in words.
    const { path } = row.protocol === "ssh" ? { path: null } : await networks.travelFor(user, row);
    if (path && !PATH_KIND_AVAILABLE[path.kind as PathKind])
        throw new RemoteRefusal("errors.kindUnavailable");
    // A tailnet path whose connector is plainly down would only time out; said now
    // instead. Only a reading that says so refuses: "starting" is also what an
    // unreadable status reads as (a slow or cut-off answer from the connector),
    // and refusing on that turned a connected network into a refusal. Read twice
    // before concluding, since a connector answers late while it is busy.
    if (path?.kind === "tailscale" && (await connectorPlainlyDown(path))) {
        throw new RemoteRefusal("reach.connectorDown");
    }
    // RDP signs in with a user name and a password; a saved user name alone (an
    // imported .rdp file never brings its password) fills the form, it does not
    // skip it.
    const shared =
        row.encryptedSecret !== null && (row.protocol !== "rdp" || row.username.length > 0);
    const own =
        shared || row.protocol === "ssh" || options.ask
            ? null
            : await prisma.remoteSavedLogin.findUnique({
                  where: { computerId_userId: { computerId: row.id, userId: user.id } },
                  select: {
                      id: true,
                      username: true,
                      encryptedSecret: true,
                      secretNonce: true,
                      secretKeyId: true
                  }
              });
    // A saved sign-in whose key is gone opens as nothing: the person is asked again.
    const ownPassword = own ? await host.remoteDesktopsHost.openRemoteSecret(own) : null;
    const signIn = shared ? "shared" : own && ownPassword ? "saved" : "";
    const now = new Date();
    const session = await prisma.remoteDesktopSession.create({
        data: {
            computerId: row.id,
            computerName: row.name,
            userId: user.id,
            orgId: row.orgId,
            protocol: row.protocol,
            requestedAt: now,
            signIn,
            pathId: path?.id ?? null,
            pathName: path?.name ?? ""
        },
        select: { id: true }
    });
    if (own && signIn === "saved") {
        await prisma.remoteSavedLogin.update({
            where: { id: own.id },
            data: { lastUsedAt: now },
            select: { id: true }
        });
    }
    await prisma.remoteComputer.update({
        where: { id: row.id },
        data: { lastUsedAt: now },
        select: { id: true }
    });
    await host.auditService.recordAudit({
        actorId: user.id,
        action: "remote-desktops.connect",
        targetType: "RemoteComputer",
        targetId: row.id,
        metadata: { protocol: row.protocol, session: session.id, signIn: signIn || "typed" }
    });
    if (row.protocol === "ssh") {
        // The server's own terminal, under the Servers permission it already has.
        return { kind: "terminal", name: row.name, href: `/apps/servers/${row.serverId}` };
    }
    const protocol = row.protocol as "rdp" | "vnc";
    const ticket = await host.remoteDesktopsHost.mintDesktopTicket({
        sid: session.id,
        uid: user.id,
        cid: row.id,
        proto: protocol,
        host: row.host,
        port: row.port,
        ...(path ? { via: path.id } : {})
    });
    // The browser's RDP and VNC clients run the sign-in themselves (CredSSP
    // happens in the page; the gateway only carries it), so the password goes to
    // this session's client and nowhere else: no other answer ever holds it.
    const password = shared
        ? ((await host.remoteDesktopsHost.openRemoteSecret(row)) ?? "")
        : (ownPassword ?? "");
    const savedLogin = signIn === "saved" && own ? own.username : null;
    return {
        kind: "desktop",
        protocol,
        name: row.name,
        destination: `${row.host}:${row.port}`,
        path: ticket.path,
        token: ticket.token,
        username: savedLogin ?? row.username,
        password,
        domain: row.domain,
        askSignIn: signIn === "",
        savedLogin
    };
}

/**
 * Keep this person's own sign-in for a computer they may open, sealed; it
 * replaces the one they had. The screen sends it once the computer accepted
 * it, so a mistyped password is never what gets remembered.
 */
export async function saveLogin(
    user: SessionUser,
    input: SavedLoginInput
): Promise<{ username: string }> {
    if (!(await mayConnect(user, input.id))) throw new RemoteRefusal("errors.notFound");
    const row = await prisma.remoteComputer.findUnique({
        where: { id: input.id },
        select: { id: true, name: true, protocol: true, orgId: true }
    });
    if (!row || row.protocol === "ssh") throw new RemoteRefusal("errors.notFound");
    if (row.protocol === "rdp" && input.username.length === 0)
        throw new RemoteRefusal("errors.checkInput");
    const sealed = await host.remoteDesktopsHost.sealRemoteSecret(input.password);
    const secret = {
        encryptedSecret: Buffer.from(sealed.encryptedSecret),
        secretNonce: Buffer.from(sealed.secretNonce),
        secretKeyId: sealed.secretKeyId
    };
    // VNC signs in with a password alone.
    const username = row.protocol === "rdp" ? input.username : "";
    await prisma.remoteSavedLogin.upsert({
        where: { computerId_userId: { computerId: row.id, userId: user.id } },
        create: { computerId: row.id, userId: user.id, username, ...secret },
        update: { username, ...secret },
        select: { id: true }
    });
    await logLoginEvent(user, row, "loginSaved");
    return { username };
}

/** Drop this person's own saved sign-in for a computer; nobody else's. */
export async function forgetLogin(user: SessionUser, computerId: string): Promise<void> {
    const gone = await prisma.remoteSavedLogin.deleteMany({
        where: { userId: user.id, computerId }
    });
    if (gone.count === 0) return;
    const row = await prisma.remoteComputer.findUnique({
        where: { id: computerId },
        select: { id: true, name: true, protocol: true, orgId: true }
    });
    if (row) await logLoginEvent(user, row, "loginForgotten");
}

/** How far back the browser may settle its own latest session. */
const SETTLE_WINDOW_MS = 10 * 60_000;

/**
 * A session that ended without a desktop, as the browser saw it (a refused
 * sign-in, a computer that never answered). The gateway's own reason wins when
 * it already gave one, since it saw the dial; the browser's fills in what only
 * it can see (the computer turned the user name or password away). Returns
 * the reason the log now holds, for the screen to say.
 */
/**
 * The browser only sees "nothing answered". When the computer's address is on a
 * mesh VPN (Tailscale, NetBird, ZeroTier), that silence means this server is not
 * on the network, so the screen offers a way in instead of "switched off".
 */
async function meshSilence(
    user: SessionUser,
    computerId: string,
    seen: SessionReason
): Promise<SessionReason> {
    if (seen !== "noAnswer") return seen;
    const [computer, route] = await Promise.all([
        prisma.remoteComputer.findUnique({ where: { id: computerId }, select: { host: true } }),
        prisma.remoteComputerRoute.findUnique({
            where: { userId_computerId: { userId: user.id, computerId } },
            select: { pathId: true }
        })
    ]);
    // Through a network path of their own, silence is the computer itself being off.
    if (route?.pathId) return seen;
    return computer && meshAddress(computer.host) ? "privateNetwork" : seen;
}

export async function settleSession(
    user: SessionUser,
    computerId: string,
    seen: SessionReason
): Promise<SessionReason> {
    const last = await prisma.remoteDesktopSession.findFirst({
        where: {
            computerId,
            userId: user.id,
            requestedAt: { gte: new Date(Date.now() - SETTLE_WINDOW_MS) }
        },
        orderBy: { requestedAt: "desc" },
        select: { id: true, reason: true, endedAt: true, outcome: true }
    });
    if (!last) return meshSilence(user, computerId, seen);
    const gateway = isSessionReason(last.reason) ? last.reason : null;
    // A refused sign-in happens after the gateway saw the computer answer, so it
    // overrides an "ended"; a dial the gateway already explained keeps its reason.
    const reason =
        seen === "credentials" ? seen : await meshSilence(user, computerId, gateway ?? seen);
    // A session that reached the desktop and then dropped stays Ended, with why;
    // only one that never got there is Failed.
    const reached =
        seen !== "credentials" && (last.outcome === "connected" || last.outcome === "ended");
    const outcome = last.outcome === "unreachable" ? "unreachable" : reached ? "ended" : "failed";
    await prisma.remoteDesktopSession.updateMany({
        where: { id: last.id },
        data: { outcome, reason, endedAt: last.endedAt ?? new Date() }
    });
    return reason;
}

/** What a failure screen offers: this person's own path for the computer, and whether they may edit it. */
export async function failureContext(
    user: SessionUser,
    computerId: string
): Promise<{ ownPathId: string | null; manager: boolean }> {
    const [route, orgId] = await Promise.all([
        prisma.remoteComputerRoute.findUnique({
            where: { userId_computerId: { userId: user.id, computerId } },
            select: { pathId: true }
        }),
        computerOrg(computerId)
    ]);
    const manager = orgId !== undefined && (await managesIn(user, orgId));
    return { ownPathId: route?.pathId ?? null, manager };
}

/**
 * Close what nobody closed: a session still Started long after its ticket
 * expired never reached the gateway (the tab was closed, the gateway was
 * down) and ends as Failed, abandoned; a Connected one the gateway stopped
 * reporting (a restart) ends at the time it was last seen, as lost. Bounded,
 * and cheap enough to run before every read of the log.
 */
export async function closeStaleSessions(now = new Date()): Promise<number> {
    const started = await prisma.remoteDesktopSession.updateMany({
        where: {
            outcome: "requested",
            endedAt: null,
            requestedAt: { lt: new Date(now.getTime() - STARTED_STALE_MS) }
        },
        data: { outcome: "failed", reason: "abandoned", endedAt: now }
    });
    const cutoff = new Date(now.getTime() - ALIVE_STALE_MS);
    const silent = await prisma.remoteDesktopSession.findMany({
        where: {
            outcome: "connected",
            endedAt: null,
            OR: [{ lastSeenAt: { lt: cutoff } }, { lastSeenAt: null, connectedAt: { lt: cutoff } }]
        },
        select: { id: true, lastSeenAt: true, connectedAt: true },
        take: 200
    });
    for (const row of silent) {
        await prisma.remoteDesktopSession.updateMany({
            where: { id: row.id, endedAt: null },
            data: {
                outcome: "ended",
                reason: "lost",
                endedAt: row.lastSeenAt ?? row.connectedAt ?? now
            }
        });
    }
    return started.count + silent.length;
}

/** One page of the open shelf's connection log, newest first; for those who manage its computers. */
export async function listSessions(
    user: SessionUser,
    cursor: string | null
): Promise<{ rows: SessionRow[]; next: string | null }> {
    const shelf = await currentShelf(user);
    if (!shelf.manager) throw new RemoteRefusal("errors.forbidden");
    if (!cursor) await closeStaleSessions();
    const rows = await prisma.remoteDesktopSession.findMany({
        where: { orgId: shelf.orgId },
        orderBy: [{ requestedAt: "desc" }, { id: "desc" }],
        take: LOG_PAGE + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: {
            id: true,
            computerId: true,
            computerName: true,
            protocol: true,
            userId: true,
            requestedAt: true,
            connectedAt: true,
            endedAt: true,
            outcome: true,
            reason: true,
            pathName: true,
            signIn: true
        }
    });
    const page = rows.slice(0, LOG_PAGE);
    const people = await prisma.user.findMany({
        where: { id: { in: [...new Set(page.map((row) => row.userId))] } },
        select: { id: true, name: true, email: true }
    });
    const names = new Map(people.map((person) => [person.id, person.name || person.email]));
    return {
        rows: page.map((row) => ({
            id: row.id,
            computerName: row.computerName,
            removed: row.computerId === null,
            protocol: row.protocol as Protocol,
            userName: names.get(row.userId) ?? "",
            requestedAt: row.requestedAt.toISOString(),
            connectedAt: row.connectedAt?.toISOString() ?? null,
            endedAt: row.endedAt?.toISOString() ?? null,
            outcome: row.outcome as Outcome,
            reason: isSessionReason(row.reason) ? row.reason : null,
            pathName: row.pathName ?? "",
            savedLogin: row.signIn === "saved"
        })),
        next: rows.length > LOG_PAGE ? (page[page.length - 1]?.id ?? null) : null
    };
}
