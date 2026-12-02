/**
 * Remote desktops' data: the computers, who may open each one, and the
 * connection log. Every function takes a caller the actions already checked
 * for the app's permission; what each one may see beyond that is decided here.
 *
 * - `remote-desktops.manage` sees, edits, shares and opens every computer.
 * - `remote-desktops.use` sees and opens the computers shared with them (an
 *   AccessGrant on `remote-desktops.computer`, to them, a team or a role).
 *
 * Server-only.
 */

import "./share-subjects";
import { prisma } from "@polaris/db";
import { own } from "./own-permission";
import { host } from "@polaris/app-host";
import { RemoteRefusal } from "./outcome";
import {
    COMPUTER_SUBJECT,
    CONNECT_CAPABILITY,
    type ComputerCard,
    type ComputerInput,
    type ComputerSettings,
    type Outcome,
    type Protocol,
    type SessionRow,
    type SessionStart
} from "../model/computers";

type SessionUser = Awaited<ReturnType<typeof host.session.requireUser>>;

/** The most computers one list holds: an office, not a data center. */
const MAX_COMPUTERS = 500;
const LOG_PAGE = 50;

const CARD_FIELDS = {
    id: true,
    name: true,
    protocol: true,
    description: true,
    username: true,
    encryptedSecret: true,
    lastUsedAt: true
} as const;

const SETTINGS_FIELDS = { ...CARD_FIELDS, host: true, port: true, domain: true, serverId: true } as const;

type CardRow = {
    id: string;
    name: string;
    protocol: string;
    description: string;
    username: string;
    encryptedSecret: Uint8Array | null;
    lastUsedAt: Date | null;
};

function card(row: CardRow): ComputerCard {
    return {
        id: row.id,
        name: row.name,
        protocol: row.protocol as Protocol,
        description: row.description,
        storedSignIn: row.protocol === "ssh" || row.username.length > 0 || row.encryptedSecret !== null,
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null
    };
}

export async function canManage(user: SessionUser): Promise<boolean> {
    return host.session.sessionCan(user, own("remote-desktops.manage"));
}

/** The computers this person may open, by name. */
export async function listComputers(user: SessionUser): Promise<{ computers: ComputerCard[]; manager: boolean }> {
    const manager = await canManage(user);
    if (manager) {
        const rows = await prisma.remoteComputer.findMany({ select: CARD_FIELDS, orderBy: { name: "asc" }, take: MAX_COMPUTERS });
        return { computers: rows.map(card), manager };
    }
    const granted = await host.accessGrants.grantedSubjects(user.id, COMPUTER_SUBJECT);
    const ids = [...granted.keys()].slice(0, MAX_COMPUTERS);
    if (ids.length === 0) return { computers: [], manager };
    const rows = await prisma.remoteComputer.findMany({ where: { id: { in: ids } }, select: CARD_FIELDS, orderBy: { name: "asc" } });
    return { computers: rows.map(card), manager };
}

/** Whether this person may open this computer right now. */
async function mayConnect(user: SessionUser, computerId: string): Promise<boolean> {
    if (await canManage(user)) return true;
    const grants = await host.accessGrants.liveGrants(user.id, COMPUTER_SUBJECT, computerId);
    return grants.some((grant) => grant.capability === CONNECT_CAPABILITY);
}

/** One computer's settings for the edit form; managers only (the action checks). */
export async function computerSettings(id: string): Promise<ComputerSettings> {
    const row = await prisma.remoteComputer.findUnique({ where: { id }, select: SETTINGS_FIELDS });
    if (!row) throw new RemoteRefusal("errors.notFound");
    return {
        ...card(row),
        host: row.host,
        port: row.port,
        domain: row.domain,
        username: row.username,
        hasPassword: row.encryptedSecret !== null,
        serverId: row.serverId
    };
}

/** Add or change a computer. The password is sealed; empty keeps the saved one. */
export async function saveComputer(user: SessionUser, input: ComputerInput): Promise<ComputerCard> {
    const fields = {
        name: input.name,
        protocol: input.protocol,
        host: input.host,
        port: input.port,
        domain: input.domain,
        username: input.username,
        serverId: input.serverId,
        description: input.description
    };
    const sealed = input.password.length > 0 ? await host.remoteDesktopsHost.sealRemoteSecret(input.password) : null;
    const secret = sealed
        ? { encryptedSecret: Buffer.from(sealed.encryptedSecret), secretNonce: Buffer.from(sealed.secretNonce), secretKeyId: sealed.secretKeyId }
        : input.forgetPassword || input.protocol === "ssh"
          ? { encryptedSecret: null, secretNonce: null, secretKeyId: null }
          : {};
    if (input.id) {
        const exists = await prisma.remoteComputer.findUnique({ where: { id: input.id }, select: { id: true } });
        if (!exists) throw new RemoteRefusal("errors.notFound");
        const row = await prisma.remoteComputer.update({ where: { id: input.id }, data: { ...fields, ...secret }, select: CARD_FIELDS });
        await host.auditService.recordAudit({ actorId: user.id, action: "remote-desktops.computer.update", targetType: "RemoteComputer", targetId: row.id });
        return card(row);
    }
    const row = await prisma.remoteComputer.create({ data: { ...fields, ...secret, createdById: user.id }, select: CARD_FIELDS });
    await host.auditService.recordAudit({ actorId: user.id, action: "remote-desktops.computer.create", targetType: "RemoteComputer", targetId: row.id });
    return card(row);
}

/** Remove a computer and every grant on it; its log stays, under its name. */
export async function removeComputer(user: SessionUser, id: string): Promise<void> {
    const removed = await prisma.$transaction(async (tx) => {
        const found = await tx.remoteComputer.findUnique({ where: { id }, select: { id: true } });
        if (!found) return false;
        await tx.remoteComputer.delete({ where: { id } });
        return true;
    });
    if (!removed) throw new RemoteRefusal("errors.notFound");
    await host.accessGrants.dropGrantsFor(COMPUTER_SUBJECT, id);
    await host.auditService.recordAudit({ actorId: user.id, action: "remote-desktops.computer.delete", targetType: "RemoteComputer", targetId: id });
}

/**
 * Open a session: checked, logged, and for RDP and VNC a gateway ticket for
 * exactly this computer. The saved sign-in goes to this person's browser only
 * for the session it starts (the client signs in from there); nothing is
 * written to the page's storage.
 */
export async function startSession(user: SessionUser, computerId: string): Promise<SessionStart> {
    if (!(await mayConnect(user, computerId))) throw new RemoteRefusal("errors.notFound");
    const row = await prisma.remoteComputer.findUnique({
        where: { id: computerId },
        select: { ...SETTINGS_FIELDS, secretNonce: true, secretKeyId: true }
    });
    if (!row) throw new RemoteRefusal("errors.notFound");
    const now = new Date();
    const session = await prisma.remoteDesktopSession.create({
        data: { computerId: row.id, computerName: row.name, userId: user.id, protocol: row.protocol, requestedAt: now },
        select: { id: true }
    });
    await prisma.remoteComputer.update({ where: { id: row.id }, data: { lastUsedAt: now }, select: { id: true } });
    await host.auditService.recordAudit({
        actorId: user.id,
        action: "remote-desktops.connect",
        targetType: "RemoteComputer",
        targetId: row.id,
        metadata: { protocol: row.protocol, session: session.id }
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
        port: row.port
    });
    const password = (await host.remoteDesktopsHost.openRemoteSecret(row)) ?? "";
    return {
        kind: "desktop",
        protocol,
        name: row.name,
        destination: `${row.host}:${row.port}`,
        path: ticket.path,
        token: ticket.token,
        username: row.username,
        password,
        domain: row.domain,
        askSignIn: protocol === "rdp" ? row.username.length === 0 : row.encryptedSecret === null
    };
}

/** A session the browser saw end before the gateway did (a refused sign-in). */
export async function settleSession(user: SessionUser, computerId: string, outcome: "failed"): Promise<void> {
    const last = await prisma.remoteDesktopSession.findFirst({
        where: { computerId, userId: user.id, endedAt: null },
        orderBy: { requestedAt: "desc" },
        select: { id: true }
    });
    if (!last) return;
    await prisma.remoteDesktopSession.updateMany({ where: { id: last.id, endedAt: null }, data: { outcome, endedAt: new Date() } });
}

/** One page of the connection log, newest first; managers only (the action checks). */
export async function listSessions(cursor: string | null): Promise<{ rows: SessionRow[]; next: string | null }> {
    const rows = await prisma.remoteDesktopSession.findMany({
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
            outcome: true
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
            outcome: row.outcome as Outcome
        })),
        next: rows.length > LOG_PAGE ? (page[page.length - 1]?.id ?? null) : null
    };
}
