/**
 * Remote desktops' data: the computers, who may open each one, and the
 * connection log. Every function takes a caller the actions already checked
 * for the app's permission; what each one may see beyond that is decided here.
 *
 * - `remote-desktops.manage` sees, edits, shares and opens every computer.
 * - `remote-desktops.use` sees and opens the computers shared with them (an
 *   AccessGrant on `remote-desktops.computer`, to them, a team or a role).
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
import { own } from "./own-permission";
import { host } from "@polaris/app-host";
import { RemoteRefusal } from "./outcome";
import { computerKey } from "../model/rdp-file";
import { computerOrder, computerWhere, cursorValues, decodeCursor, effectiveQuery, encodeCursor, keysetAfter } from "./computer-query";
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
    type SessionStart
} from "../model/computers";

type SessionUser = Awaited<ReturnType<typeof host.session.requireUser>>;

/** One page of the computer list; the rest load on request. */
const LIST_PAGE = 50;
/** The most shared computers one person's list is drawn from. */
const MAX_SHARED = 10_000;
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
    port: true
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
    host: string;
    port: number;
};

/** `host`, or `host:port` when it listens somewhere other than its protocol's own port. */
function address(row: CardRow): string {
    if (!row.host) return "";
    const protocol = row.protocol as Protocol;
    if (!row.port || row.port === DEFAULT_PORTS[protocol]) return row.host;
    return row.host.includes(":") ? `[${row.host}]:${row.port}` : `${row.host}:${row.port}`;
}

/** The address is an administrator's to see, so it is left off everyone else's card. */
function card(row: CardRow, manager = true, saved = false): ComputerCard {
    return {
        ...(manager ? { address: address(row) } : {}),
        id: row.id,
        name: row.name,
        protocol: row.protocol as Protocol,
        description: row.description,
        // A user name with no password still asks for one when connecting.
        storedSignIn: row.protocol === "ssh" || row.encryptedSecret !== null || saved,
        lastUsedAt: row.lastUsedAt?.toISOString() ?? null
    };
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
    computer: { id: string; name: string; protocol: string },
    event: "loginSaved" | "loginForgotten"
): Promise<void> {
    const now = new Date();
    await prisma.remoteDesktopSession.create({
        data: {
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
        action: event === "loginSaved" ? "remote-desktops.login.save" : "remote-desktops.login.forget",
        targetType: "RemoteComputer",
        targetId: computer.id
    });
}

export async function canManage(user: SessionUser): Promise<boolean> {
    return host.session.sessionCan(user, own("remote-desktops.manage"));
}

/**
 * One page of the computers this person may open: filtered, ordered and cut in
 * the database, the next page continuing after the last row by its sort keys.
 */
export async function listComputers(user: SessionUser, asked: ComputerQuery = computerQuerySchema.parse({})): Promise<ComputerPage> {
    const manager = await canManage(user);
    const query = effectiveQuery(asked, manager);
    const needsShared = !manager || query.access === "shared";
    const granted = needsShared ? [...(await host.accessGrants.grantedSubjects(user.id, COMPUTER_SUBJECT)).keys()] : [];
    // A share taken back takes this person's saved sign-in for it with it.
    if (!manager && !query.cursor) {
        await prisma.remoteSavedLogin.deleteMany({ where: { userId: user.id, computerId: { notIn: granted } } });
    }
    const sharedIds = granted.slice(0, MAX_SHARED);
    if (needsShared && sharedIds.length === 0) return { computers: [], manager, next: null };
    const where = computerWhere(query, { manager, userId: user.id, sharedIds });
    const after = query.cursor ? decodeCursor(query.cursor, query.sort, query.direction) : null;
    if (after) where.AND = [...((where.AND as unknown[] | undefined) ?? []), keysetAfter(query.sort, query.direction, after)];
    const rows = (await prisma.remoteComputer.findMany({
        where,
        select: CARD_FIELDS,
        orderBy: computerOrder(query.sort, query.direction),
        take: LIST_PAGE + 1
    } as Parameters<typeof prisma.remoteComputer.findMany>[0])) as CardRow[];
    const page = rows.slice(0, LIST_PAGE);
    const last = page.at(-1);
    const next = rows.length > LIST_PAGE && last ? encodeCursor(query.sort, query.direction, cursorValues(query.sort, last)) : null;
    const saved = await savedFor(user.id, page.map((row) => row.id));
    return { computers: page.map((row) => card(row, manager, saved.has(row.id))), manager, next };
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

/**
 * Which of these computers are already here, by `computerKey` (address, port,
 * user). One query over the candidates' addresses, so it costs the same at ten
 * computers or ten thousand.
 */
export async function existingKeys(candidates: readonly { host: string; port: number; username: string }[]): Promise<Set<string>> {
    const hosts = [...new Set(candidates.map((one) => one.host))].filter((one) => one.length > 0);
    if (hosts.length === 0) return new Set();
    const rows = await prisma.remoteComputer.findMany({ where: { host: { in: hosts } }, select: { host: true, port: true, username: true } });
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
    const seen = await existingKeys(inputs);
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
            created.push(await saveComputer(user, { ...input, id: null }));
        } catch (caught) {
            console.error("polaris: an imported computer was not added:", caught);
            failed.push(index);
        }
    }
    return { created, duplicates, failed };
}

/** Remove a computer and every grant on it; its log stays, under its name. */
export async function removeComputer(user: SessionUser, id: string): Promise<void> {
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
    await host.auditService.recordAudit({ actorId: user.id, action: "remote-desktops.computer.delete", targetType: "RemoteComputer", targetId: id });
}

/**
 * Open a session: checked, logged, and for RDP and VNC a gateway ticket for
 * exactly this computer. The saved sign-in goes to this person's browser only
 * for the session it starts (the client signs in from there); nothing is
 * written to the page's storage.
 */
export async function startSession(user: SessionUser, computerId: string, options: { ask?: boolean } = {}): Promise<SessionStart> {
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
    // RDP signs in with a user name and a password; a saved user name alone (an
    // imported .rdp file never brings its password) fills the form, it does not
    // skip it.
    const shared = row.encryptedSecret !== null && (row.protocol !== "rdp" || row.username.length > 0);
    const own =
        shared || row.protocol === "ssh" || options.ask
            ? null
            : await prisma.remoteSavedLogin.findUnique({
                  where: { computerId_userId: { computerId: row.id, userId: user.id } },
                  select: { id: true, username: true, encryptedSecret: true, secretNonce: true, secretKeyId: true }
              });
    // A saved sign-in whose key is gone opens as nothing: the person is asked again.
    const ownPassword = own ? await host.remoteDesktopsHost.openRemoteSecret(own) : null;
    const signIn = shared ? "shared" : own && ownPassword ? "saved" : "";
    const now = new Date();
    const session = await prisma.remoteDesktopSession.create({
        data: { computerId: row.id, computerName: row.name, userId: user.id, protocol: row.protocol, requestedAt: now, signIn },
        select: { id: true }
    });
    if (own && signIn === "saved") {
        await prisma.remoteSavedLogin.update({ where: { id: own.id }, data: { lastUsedAt: now }, select: { id: true } });
    }
    await prisma.remoteComputer.update({ where: { id: row.id }, data: { lastUsedAt: now }, select: { id: true } });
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
        port: row.port
    });
    // The browser's RDP and VNC clients run the sign-in themselves (CredSSP
    // happens in the page; the gateway only carries it), so the password goes to
    // this session's client and nowhere else: no other answer ever holds it.
    const password = shared ? ((await host.remoteDesktopsHost.openRemoteSecret(row)) ?? "") : (ownPassword ?? "");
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
export async function saveLogin(user: SessionUser, input: SavedLoginInput): Promise<{ username: string }> {
    if (!(await mayConnect(user, input.id))) throw new RemoteRefusal("errors.notFound");
    const row = await prisma.remoteComputer.findUnique({ where: { id: input.id }, select: { id: true, name: true, protocol: true } });
    if (!row || row.protocol === "ssh") throw new RemoteRefusal("errors.notFound");
    if (row.protocol === "rdp" && input.username.length === 0) throw new RemoteRefusal("errors.checkInput");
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
    const gone = await prisma.remoteSavedLogin.deleteMany({ where: { userId: user.id, computerId } });
    if (gone.count === 0) return;
    const row = await prisma.remoteComputer.findUnique({ where: { id: computerId }, select: { id: true, name: true, protocol: true } });
    if (row) await logLoginEvent(user, row, "loginForgotten");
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
            outcome: true,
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
            savedLogin: row.signIn === "saved"
        })),
        next: rows.length > LOG_PAGE ? (page[page.length - 1]?.id ?? null) : null
    };
}
