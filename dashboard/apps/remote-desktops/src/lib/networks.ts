/**
 * Network paths' data: the paths a person sees and may manage, a person's own
 * way to a computer, and which path a session travels. Who may do what is
 * `canManagePath` / `canUsePath` (model/networks.ts), the same functions the
 * screens draw from; this module is where the server enforces them.
 *
 * A path's sign-in is sealed by the host on the way in and never leaves the
 * server again: no function here returns it, and the gateway asks for it by
 * session over loopback.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { RemoteRefusal } from "./outcome";
import type { RemoteDesktopsKey } from "../../messages";
import { isReachState, type ReachState } from "../model/reach";
import * as nets from "../model/networks";

type SessionUser = Awaited<ReturnType<typeof host.session.requireUser>>;

const VIEW_FIELDS = {
    id: true,
    name: true,
    scope: true,
    ownerId: true,
    orgId: true,
    kind: true,
    config: true,
    encryptedSecret: true
} as const;

type ViewRow = {
    id: string;
    name: string;
    scope: string;
    ownerId: string | null;
    orgId: string | null;
    kind: string;
    config: unknown;
    encryptedSecret: Uint8Array | null;
};

interface SshConfig {
    host: string;
    port: number;
    username: string;
    authMethod: nets.SshAuthMethod;
    hostKeys: string[];
}

function sshConfig(config: unknown): SshConfig {
    const value = (config ?? {}) as Partial<SshConfig>;
    return {
        host: typeof value.host === "string" ? value.host : "",
        port: typeof value.port === "number" ? value.port : 22,
        username: typeof value.username === "string" ? value.username : "",
        authMethod: value.authMethod === "key" ? "key" : "password",
        hostKeys: Array.isArray(value.hostKeys) ? value.hostKeys.filter((key): key is string => typeof key === "string") : []
    };
}

/** A tailnet path's control server from its stored settings; null is Tailscale's own. */
function loginServerOf(config: unknown): string | null {
    const value = (config ?? {}) as { loginServer?: unknown };
    return typeof value.loginServer === "string" && value.loginServer ? value.loginServer : null;
}

/** Who is asking, with the organizations they belong to and manage. */
export async function pathActor(user: SessionUser): Promise<{ actor: nets.PathActor; orgs: nets.PathOrg[] }> {
    const orgs = await host.remoteDesktopsHost.networkOrgs(user.id);
    return {
        actor: {
            userId: user.id,
            isAdmin: (user as { isAdmin?: boolean }).isAdmin === true,
            memberOrgs: new Set(orgs.map((org) => org.id)),
            managedOrgs: new Set(orgs.filter((org) => org.manages).map((org) => org.id))
        },
        orgs
    };
}

function view(row: ViewRow, actor: nets.PathActor, orgs: readonly nets.PathOrg[]): nets.PathView {
    const config = sshConfig(row.config);
    return {
        id: row.id,
        name: row.name,
        scope: row.scope as nets.PathScope,
        orgId: row.orgId,
        orgName: orgs.find((org) => org.id === row.orgId)?.name ?? null,
        kind: row.kind as nets.PathKind,
        host: config.host,
        port: config.port,
        username: config.username,
        authMethod: config.authMethod,
        hasSecret: row.encryptedSecret !== null,
        manageable: nets.canManagePath(actor, row),
        loginServer: row.kind === "tailscale" ? loginServerOf(row.config) : null
    };
}

/** Every path this person may travel: their own, their organizations', the instance's. */
async function usableRows(actor: nets.PathActor): Promise<ViewRow[]> {
    return prisma.remoteNetworkPath.findMany({
        where: {
            OR: [
                { scope: "personal", ownerId: actor.userId },
                { scope: "organization", orgId: { in: [...actor.memberOrgs] } },
                { scope: "instance" }
            ]
        },
        select: VIEW_FIELDS,
        orderBy: { name: "asc" },
        take: nets.MAX_PATHS
    });
}

/**
 * The caller as seen from the open shelf: on their own, no organization's
 * paths; in an organization, that organization's only (and none when they are
 * no longer a member of it).
 */
async function shelfActor(user: SessionUser): Promise<{ actor: nets.PathActor; orgs: nets.PathOrg[] }> {
    const [{ actor, orgs }, shelf] = await Promise.all([pathActor(user), host.workspaceScope.currentShelf(user.id)]);
    const open = orgs.filter((org) => org.id === shelf.orgId);
    return {
        actor: {
            ...actor,
            memberOrgs: new Set(open.map((org) => org.id)),
            managedOrgs: new Set(open.filter((org) => org.manages).map((org) => org.id))
        },
        orgs: open
    };
}

/** The paths of the open shelf: the caller's own, the open organization's, the instance's. */
export async function listPaths(
    user: SessionUser
): Promise<{ paths: nets.PathView[]; orgs: nets.PathOrg[]; scopes: nets.PathScope[]; tailnet: nets.TailnetSupport }> {
    const { actor, orgs } = await shelfActor(user);
    const [rows, tailnet] = await Promise.all([usableRows(actor), host.remoteDesktopsHost.tailnetSupport()]);
    return { paths: rows.map((row) => view(row, actor, orgs)), orgs, scopes: nets.creatableScopes(actor), tailnet };
}

/** The sentence for a path that did not sign in when it was tried. */
function testRefusal(reason: string): RemoteDesktopsKey {
    if (reason === "jumpLogin" || reason === "jumpIdentity" || reason === "jumpForward" || reason === "jumpUnreachable") {
        return `reach.${reason}` as RemoteDesktopsKey;
    }
    return "reach.jumpUnreachable";
}

/**
 * Add or change a path. A new sign-in, or a change to where it signs in, is
 * tried first (through the gateway, which pins the server's key on success);
 * a path that does not sign in is not saved. Changing where it signs in needs
 * the secret typed again, so a saved one is never sent somewhere new.
 */
export async function savePath(user: SessionUser, input: nets.PathInput): Promise<nets.PathView> {
    const { actor, orgs } = await pathActor(user);
    if (!nets.PATH_KIND_AVAILABLE[input.kind]) throw new RemoteRefusal("errors.kindUnavailable");
    const ownership = { scope: input.scope, ownerId: input.scope === "personal" ? user.id : null, orgId: input.orgId };
    if (!nets.canManagePath(actor, ownership)) throw new RemoteRefusal("errors.pathForbidden");
    const existing = input.id
        ? await prisma.remoteNetworkPath.findUnique({ where: { id: input.id }, select: { ...VIEW_FIELDS, secretNonce: true } })
        : null;
    if (input.id && (!existing || !nets.canManagePath(actor, existing))) throw new RemoteRefusal("errors.pathNotFound");
    if (existing && existing.kind !== input.kind) throw new RemoteRefusal("errors.kindChange");
    if (input.kind === "tailscale") return saveTailnetPath(user, input, actor, orgs, ownership, existing);
    const before = existing ? sshConfig(existing.config) : null;
    const typedSecret = input.authMethod === "key" ? input.privateKey.length > 0 : input.password.length > 0;
    const moved =
        !before || before.host !== input.host || before.port !== input.port || before.username !== input.username || before.authMethod !== input.authMethod;
    if (moved && !typedSecret) throw new RemoteRefusal("errors.secretAgain");
    let hostKeys = before?.hostKeys ?? [];
    let sealed: Awaited<ReturnType<typeof host.remoteDesktopsHost.sealPathSecret>> | null = null;
    if (typedSecret) {
        const secret = input.authMethod === "key" ? { privateKey: input.privateKey, passphrase: input.passphrase || undefined } : { password: input.password };
        const tried = await host.remoteDesktopsHost.testSshPath({ host: input.host, port: input.port, username: input.username, ...secret });
        if (!tried) throw new RemoteRefusal("errors.gatewayDown");
        if (tried.reason !== "reachable" || !tried.hostKey) throw new RemoteRefusal(testRefusal(tried.reason));
        hostKeys = [tried.hostKey];
        sealed = await host.remoteDesktopsHost.sealPathSecret(secret);
    }
    const data = {
        name: input.name,
        scope: input.scope,
        ownerId: ownership.ownerId,
        orgId: ownership.orgId,
        kind: input.kind,
        config: { host: input.host, port: input.port, username: input.username, authMethod: input.authMethod, hostKeys },
        ...(sealed
            ? { encryptedSecret: Buffer.from(sealed.encryptedSecret), secretNonce: Buffer.from(sealed.secretNonce), secretKeyId: sealed.secretKeyId }
            : {})
    };
    const row = existing
        ? await prisma.remoteNetworkPath.update({ where: { id: existing.id }, data, select: VIEW_FIELDS })
        : await prisma.remoteNetworkPath.create({ data: { ...data, createdById: user.id }, select: VIEW_FIELDS });
    if (existing && !nets.sharedPath(row)) {
        // A path that became one person's can no longer be a computer's own way in.
        await prisma.remoteComputer.updateMany({ where: { pathId: row.id }, data: { pathId: null, reachState: null, reachCheckedAt: null } });
    }
    if (existing && moved) {
        // Where it signs in changed: what was checked through it no longer stands.
        await prisma.remoteComputer.updateMany({ where: { pathId: row.id }, data: { reachState: null, reachCheckedAt: null } });
        await prisma.remoteComputerRoute.updateMany({ where: { pathId: row.id }, data: { reachState: null, reachCheckedAt: null } });
    }
    await host.auditService.recordAudit({
        actorId: user.id,
        action: existing ? "remote-desktops.path.update" : "remote-desktops.path.create",
        targetType: "RemoteNetworkPath",
        targetId: row.id,
        metadata: { scope: row.scope, kind: row.kind }
    });
    return view(row, actor, orgs);
}

/**
 * A tailnet path: its control server and, when one is typed, its auth key
 * (sealed; empty keeps the saved one, or signs in with a link). Saved, then its
 * connector started or restarted with what was saved; a Polaris that cannot
 * run one refuses in the sentence that says why, and saves nothing.
 */
async function saveTailnetPath(
    user: SessionUser,
    input: nets.PathInput,
    actor: nets.PathActor,
    orgs: readonly nets.PathOrg[],
    ownership: { scope: string; ownerId: string | null; orgId: string | null; },
    existing: { id: string; config: unknown; } | null
): Promise<nets.PathView> {
    const support = await host.remoteDesktopsHost.tailnetSupport();
    if (support !== "ready") throw new RemoteRefusal(support === "limited" ? "errors.tailnetLimited" : "errors.tailnetUpdate");
    const loginServer = input.loginServer || null;
    // A key is only ever spent where it was typed for: a new control server needs it typed again.
    const moved = existing !== null && loginServerOf(existing.config) !== loginServer;
    const sealed = input.authKey ? await host.remoteDesktopsHost.sealTailnetKey(input.authKey) : null;
    const data = {
        name: input.name,
        scope: input.scope,
        ownerId: ownership.ownerId,
        orgId: ownership.orgId,
        kind: input.kind,
        config: { loginServer },
        ...(sealed
            ? { encryptedSecret: Buffer.from(sealed.encryptedSecret), secretNonce: Buffer.from(sealed.secretNonce), secretKeyId: sealed.secretKeyId }
            : moved
              ? { encryptedSecret: null, secretNonce: null, secretKeyId: null }
              : {})
    };
    const select = { ...VIEW_FIELDS, secretNonce: true, secretKeyId: true } as const;
    const row = existing
        ? await prisma.remoteNetworkPath.update({ where: { id: existing.id }, data, select })
        : await prisma.remoteNetworkPath.create({ data: { ...data, createdById: user.id }, select });
    if (existing && !nets.sharedPath(row)) {
        await prisma.remoteComputer.updateMany({ where: { pathId: row.id }, data: { pathId: null, reachState: null, reachCheckedAt: null } });
    }
    if (moved) {
        // Signed out of the old tailnet before it signs in to the new one.
        await host.remoteDesktopsHost.removeTailnetPath(row.id);
        await prisma.remoteComputer.updateMany({ where: { pathId: row.id }, data: { reachState: null, reachCheckedAt: null } });
        await prisma.remoteComputerRoute.updateMany({ where: { pathId: row.id }, data: { reachState: null, reachCheckedAt: null } });
    }
    await host.remoteDesktopsHost.startTailnetPath(row);
    await host.auditService.recordAudit({
        actorId: user.id,
        action: existing ? "remote-desktops.path.update" : "remote-desktops.path.create",
        targetType: "RemoteNetworkPath",
        targetId: row.id,
        metadata: { scope: row.scope, kind: row.kind }
    });
    return view(row, actor, orgs);
}

/**
 * Where a tailnet path's connector stands, for anyone who may travel it; the
 * login link only for whoever manages the path.
 */
export async function pathStatus(user: SessionUser, id: string): Promise<nets.ConnectorView> {
    const { actor } = await pathActor(user);
    const row = await prisma.remoteNetworkPath.findUnique({
        where: { id },
        select: { id: true, scope: true, ownerId: true, orgId: true, kind: true, config: true }
    });
    if (!row || !nets.canUsePath(actor, row) || row.kind !== "tailscale") throw new RemoteRefusal("errors.pathNotFound");
    const status = await host.remoteDesktopsHost.tailnetPathStatus(row, nets.canManagePath(actor, row));
    return { state: status.state, loginUrl: status.loginUrl, host: status.host, tailnet: status.tailnet };
}

/** Start a tailnet path's connector again (it was stopped, or never came up). Managers only. */
export async function startPath(user: SessionUser, id: string): Promise<void> {
    const { actor } = await pathActor(user);
    const row = await prisma.remoteNetworkPath.findUnique({ where: { id }, select: TRAVEL_FIELDS });
    if (!row || !nets.canManagePath(actor, row) || row.kind !== "tailscale") throw new RemoteRefusal("errors.pathNotFound");
    const support = await host.remoteDesktopsHost.tailnetSupport();
    if (support !== "ready") throw new RemoteRefusal(support === "limited" ? "errors.tailnetLimited" : "errors.tailnetUpdate");
    await host.remoteDesktopsHost.startTailnetPath(row);
}

/** Remove a path: computers that used it go back to Direct, people's own ways through it are dropped. */
export async function removePath(user: SessionUser, id: string): Promise<void> {
    const { actor } = await pathActor(user);
    const row = await prisma.remoteNetworkPath.findUnique({ where: { id }, select: { id: true, scope: true, ownerId: true, orgId: true, kind: true } });
    if (!row || !nets.canManagePath(actor, row)) throw new RemoteRefusal("errors.pathNotFound");
    // A tailnet path's connector signs out and goes first, so nothing is left on the tailnet.
    if (row.kind === "tailscale") await host.remoteDesktopsHost.removeTailnetPath(id);
    await prisma.remoteNetworkPath.delete({ where: { id } });
    await host.auditService.recordAudit({ actorId: user.id, action: "remote-desktops.path.delete", targetType: "RemoteNetworkPath", targetId: id });
}

/** A path as a session or a check travels it: what the host needs to dial through it. */
export interface TravelPath {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly config: unknown;
    readonly encryptedSecret: Uint8Array | null;
    readonly secretNonce: Uint8Array | null;
    readonly secretKeyId: string | null;
}

const TRAVEL_FIELDS = {
    id: true,
    name: true,
    kind: true,
    config: true,
    encryptedSecret: true,
    secretNonce: true,
    secretKeyId: true,
    scope: true,
    ownerId: true,
    orgId: true
} as const;

/**
 * The way this person reaches a computer: their own path for it when they set
 * one, else the computer's. `own` says which, so a check is recorded in the
 * right place. A computer's path this person may not travel (an organization's
 * they are not on) is refused in words, never dialed.
 */
export async function travelFor(
    user: SessionUser,
    computer: { id: string; pathId: string | null }
): Promise<{ path: TravelPath | null; own: boolean }> {
    const route = await prisma.remoteComputerRoute.findUnique({
        where: { userId_computerId: { userId: user.id, computerId: computer.id } },
        select: { path: { select: TRAVEL_FIELDS } }
    });
    const pathId = route?.path.id ?? computer.pathId;
    if (!pathId) return { path: null, own: false };
    const path = route?.path ?? (await prisma.remoteNetworkPath.findUnique({ where: { id: pathId }, select: TRAVEL_FIELDS }));
    if (!path) return { path: null, own: false };
    const { actor } = await pathActor(user);
    if (!nets.canUsePath(actor, path)) throw new RemoteRefusal(route ? "errors.pathNotFound" : "errors.pathNotYours");
    return { path, own: Boolean(route) };
}

/**
 * Set or clear this person's own way to a computer they may open. Only a path
 * they may travel; null goes back to the computer's own way.
 */
export async function setRoute(user: SessionUser, computerId: string, pathId: string | null): Promise<void> {
    if (pathId === null) {
        await prisma.remoteComputerRoute.deleteMany({ where: { userId: user.id, computerId } });
        return;
    }
    const { actor } = await pathActor(user);
    const path = await prisma.remoteNetworkPath.findUnique({ where: { id: pathId }, select: { scope: true, ownerId: true, orgId: true, kind: true } });
    if (!path || !nets.canUsePath(actor, path)) throw new RemoteRefusal("errors.pathNotFound");
    if (!nets.PATH_KIND_AVAILABLE[path.kind as nets.PathKind]) throw new RemoteRefusal("errors.kindUnavailable");
    await prisma.remoteComputerRoute.upsert({
        where: { userId_computerId: { userId: user.id, computerId } },
        create: { userId: user.id, computerId, pathId },
        update: { pathId, reachState: null, reachCheckedAt: null }
    });
}

/** Whether a path may be a computer's own way in, chosen by this manager. */
export async function assertComputerPath(user: SessionUser, pathId: string | null): Promise<void> {
    if (pathId === null) return;
    const { actor } = await pathActor(user);
    const path = await prisma.remoteNetworkPath.findUnique({ where: { id: pathId }, select: { scope: true, ownerId: true, orgId: true, kind: true } });
    if (!path || !nets.canUsePath(actor, path)) throw new RemoteRefusal("errors.pathNotFound");
    if (!nets.sharedPath(path)) throw new RemoteRefusal("errors.pathPersonal");
    if (!nets.PATH_KIND_AVAILABLE[path.kind as nets.PathKind]) throw new RemoteRefusal("errors.kindUnavailable");
}

/** A stored verdict as the screens read it, or null for none or one this version does not know. */
export function readReach(state: string | null | undefined): ReachState | null {
    return isReachState(state) ? state : null;
}
