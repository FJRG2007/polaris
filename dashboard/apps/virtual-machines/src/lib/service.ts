/**
 * Virtual machines on the server: who may do what, how a hypervisor is
 * reached, and every change made to one. Each exported function checks the
 * caller's permission itself, so no screen, action or tool can skip it.
 *
 * Two ways in, neither needing a terminal:
 * - an enrolled Polaris server: Polaris signs in over its SSH session,
 *   installs Incus when asked (a button, behind `virtual-machines.manage`),
 *   has it listen on the server's loopback only, and trusts its own client
 *   certificate there. The API is then reached through that SSH session, so
 *   it never faces a network.
 * - an Incus somebody already runs: a trust token made on it, pasted once. The
 *   token names the server's certificate, which is pinned from then on.
 *
 * Server-only.
 */

import * as store from "./store";
import * as moves from "./moves";
import { ofConnection, type MoveStage } from "./move-store";
import type { MoveMode, MovePlan } from "./move-plan";
import * as life from "./life-store";
import * as shares from "./shares";
import { list as listShares } from "./share-store";
import * as machines from "./machines";
import { own } from "./own-permission";
import { openSecret, sealSecret } from "./secrets";
import { randomUUID } from "node:crypto";
import { host } from "@polaris/app-host";
import { IncusEngine } from "./engine/incus";
import { createClientIdentity } from "./engine/x509";
import type { AppHostTypes } from "@polaris/app-host";
import { openTls, type TransportIdentity } from "./engine/incus-transport";
import { openSsh, refuse, tcp, withEngine } from "./reach";
import { execCommand, forwardOut, quoteWord, type Client } from "@polaris/ssh";
import { installSteps, loopbackTarget } from "./install-plan";
import { catalogEntry, decodeTrustToken, splitAddress, type CreateInput, type ResizeInput, type ScheduleInput } from "../model/catalog";
import { EngineError, type InstanceSummary, type InstanceUsage, type PowerAction } from "./engine/types";

type SessionUser = AppHostTypes["SessionUser"];

export const USE = own("virtual-machines.use");
export const MANAGE = own("virtual-machines.manage");

export async function requireUse(): Promise<SessionUser> {
    return host.session.requirePermission(USE);
}

export async function requireManage(): Promise<SessionUser> {
    return host.session.requirePermission(MANAGE);
}

export async function canManage(user: SessionUser): Promise<boolean> {
    return host.session.sessionCan(user, MANAGE);
}

// --- Connections --------------------------------------------------------------

export interface ConnectionView {
    readonly id: string;
    readonly name: string;
    readonly engine: string;
    /** Reached through this enrolled server, or null for one reached directly. */
    readonly hostId: string | null;
    readonly address: string;
    readonly project: string;
    readonly pool: string;
    /** Whether this reader may open a console here (the server is theirs). */
    readonly console: boolean;
}

function view(row: store.ConnectionRow, user: SessionUser): ConnectionView {
    return {
        id: row.id,
        name: row.name,
        engine: row.engine,
        hostId: row.host_id,
        address: row.host_id ? "" : `${row.address}:${row.port}`,
        project: row.project,
        pool: row.storage_pool,
        console: Boolean(row.host_id && row.host_owner_id === user.id)
    };
}

export async function listConnections(): Promise<{ connections: ConnectionView[]; manage: boolean; backups: boolean; ports: boolean }> {
    const user = await requireUse();
    const rows = await store.listConnections();
    const [manage, share] = await Promise.all([canManage(user), host.machinePorts.mayShare()]);
    return { connections: rows.map((row) => view(row, user)), manage, backups: user.isAdmin, ports: manage && share };
}

/** The reader's own enrolled servers, for "Use one of my servers". */
export async function listOwnServers(): Promise<{ id: string; name: string; sudo: boolean }[]> {
    const user = await requireManage();
    const hosts = await host.hostService.listHosts(user.id);
    return hosts.slice(0, 500).map((one) => ({ id: one.id, name: one.name, sudo: Boolean(one.sudo) || one.username === "root" }));
}

/** Connect an Incus that already runs, with a trust token made on it. */
export async function connectWithToken(name: string, token: string): Promise<ConnectionView> {
    const user = await requireManage();
    const parsed = decodeTrustToken(token);
    if (!parsed) return refuse("errors.badToken");
    const identity = createClientIdentity("polaris");
    let lastFailure: unknown = null;
    for (const address of parsed.addresses.slice(0, 4)) {
        const target = splitAddress(address);
        if (!target) continue;
        const engine = new IncusEngine({
            connect: tcp(target.host, target.port),
            identity: { certificatePem: identity.certificatePem, keyPem: identity.keyPem, serverFingerprint: parsed.fingerprint },
            project: "default",
            pool: "default"
        });
        try {
            await engine.trustWithToken(token.trim(), `polaris-${randomUUID().slice(0, 8)}`);
            if (!(await engine.probe()).trusted) throw new EngineError("untrusted");
            const pool = await defaultPool(engine);
            const id = await store.insertConnection(
                {
                    name,
                    engine: "incus",
                    address: target.host,
                    port: target.port,
                    host_id: null,
                    host_owner_id: null,
                    project: "default",
                    storage_pool: pool,
                    client_certificate: identity.certificatePem,
                    client_key_sealed: await sealSecret(identity.keyPem),
                    server_fingerprint: parsed.fingerprint
                },
                user.id
            );
            return view((await store.findConnection(id))!, user);
        } catch (caught) {
            lastFailure = caught;
        }
    }
    if (lastFailure instanceof EngineError) throw lastFailure;
    return refuse("errors.unreachable");
}

async function defaultPool(engine: IncusEngine): Promise<string> {
    // `default` is what `incus admin init --auto` makes; an existing server may name its own.
    const pools = await engine.storagePools().catch(() => [] as string[]);
    return pools.includes("default") ? "default" : (pools[0] ?? "default");
}

/** What a server says when asked about Incus over SSH. */
interface Run {
    (argv: readonly string[], input?: string): Promise<{ code: number; out: string }>;
}

function runner(client: Client, root: boolean): Run {
    return async (argv, input) => {
        const parts: Buffer[] = [];
        const line = [...(root ? ["sudo", "-n", "--"] : []), ...argv].map(quoteWord).join(" ");
        const result = await execCommand(client, line, { onStdout: (chunk) => void parts.push(chunk), ...(input !== undefined ? { input } : {}) });
        return { code: result.code, out: Buffer.concat(parts).toString("utf8").slice(0, 64 * 1024) };
    };
}

/** Work on one of the reader's enrolled servers with administrator rights, over SSH. */
async function onServer<T>(hostId: string, userId: string, work: (run: Run, client: Client) => Promise<T>): Promise<T> {
    const connection = await host.hostService.getHostConnection(hostId, userId).catch(() => null);
    if (!connection) return refuse("errors.serverGone");
    const root = connection.username !== "root";
    if (root && !connection.sudo) return refuse("errors.needsSudo");
    const client = await openSsh(connection).catch(() => null);
    if (!client) return refuse("errors.sshFailed");
    try {
        return await work(runner(client, root), client);
    } finally {
        client.end();
    }
}

/** Install Incus, or bring it up to date where it is already. */
async function installIncus(run: Run): Promise<void> {
    const steps = installSteps((await run(["cat", "/etc/os-release"])).out);
    if (!steps) return refuse("errors.unsupportedOs");
    for (const step of steps) if ((await run(step.argv, step.input)).code !== 0) return refuse("errors.installFailed");
}

/**
 * Use Incus on one of the reader's enrolled servers: install it first when
 * asked and missing, have it listen on the loopback when it listens nowhere,
 * and trust Polaris's own certificate there. Every command is a fixed word
 * list, quoted word by word; the certificate travels on stdin.
 */
export async function connectServer(name: string, hostId: string, install: boolean): Promise<ConnectionView> {
    const user = await requireManage();
    return onServer(hostId, user.id, async (run, client) => {
        if ((await run(["incus", "--version"])).code !== 0) {
            if (!install) return refuse("errors.notInstalled");
            await installIncus(run);
            await run(["systemctl", "enable", "--now", "incus.socket", "incus.service"]);
            if ((await run(["incus", "--version"])).code !== 0) return refuse("errors.installFailed");
        }
        const pools = await run(["incus", "storage", "list", "--format", "csv"]);
        if (pools.code !== 0) return refuse("errors.incusDown");
        if (!pools.out.trim() && (await run(["incus", "admin", "init", "--auto"])).code !== 0) return refuse("errors.initFailed");
        const listening = (await run(["incus", "config", "get", "core.https_address"])).out.trim();
        if (!listening && (await run(["incus", "config", "set", "core.https_address", "127.0.0.1:8443"])).code !== 0) return refuse("errors.initFailed");
        const target = loopbackTarget(listening || "127.0.0.1:8443");
        const identity = createClientIdentity("polaris");
        const label = `polaris-${randomUUID().slice(0, 8)}`;
        if ((await run(["incus", "config", "trust", "add-certificate", "-", "--name", label], identity.certificatePem)).code !== 0)
            return refuse("errors.trustFailed");
        // The tunnel is the SSH session, whose host key is pinned: the certificate
        // it leads to is the server's own, and is pinned from here on.
        const first: TransportIdentity = { certificatePem: identity.certificatePem, keyPem: identity.keyPem, serverFingerprint: null };
        const { socket, fingerprint } = await openTls(() => forwardOut(client, target.address, target.port), first);
        socket.destroy();
        const engine = new IncusEngine({
            connect: () => forwardOut(client, target.address, target.port),
            identity: { ...first, serverFingerprint: fingerprint },
            project: "default",
            pool: "default"
        });
        if (!(await engine.probe()).trusted) return refuse("errors.trustFailed");
        const id = await store.insertConnection(
            {
                name,
                engine: "incus",
                address: target.address,
                port: target.port,
                host_id: hostId,
                host_owner_id: user.id,
                project: "default",
                storage_pool: await defaultPool(engine),
                client_certificate: identity.certificatePem,
                client_key_sealed: await sealSecret(identity.keyPem),
                server_fingerprint: fingerprint
            },
            user.id
        );
        return view((await store.findConnection(id))!, user);
    });
}

/**
 * Bring Incus on a connected server up to the version its maintainers publish. The
 * machines on it keep running: only the program that manages them restarts.
 */
export async function updateIncus(connectionId: string): Promise<void> {
    const user = await requireManage();
    const row = await store.findConnection(connectionId);
    if (!row) return refuse("errors.connectionGone");
    if (!row.host_id || row.host_owner_id !== user.id) return refuse("errors.updateNotYours");
    if ((await ofConnection(connectionId)).length > 0) return refuse("errors.connectionMoving");
    await onServer(row.host_id, user.id, installIncus);
    // It answers again in seconds; a screen that asked sooner would read an outage.
    for (let left = 20; ; left -= 1) {
        const answered = await withEngine(connectionId, (engine) => engine.probe()).catch(() => null);
        if (answered?.trusted) return;
        if (left === 0) return refuse("errors.incusDown");
        await new Promise((done) => setTimeout(done, 1_500));
    }
}

/** Forget a connection. The machines keep running where they are. */
export async function removeConnection(connectionId: string): Promise<void> {
    await requireManage();
    if ((await ofConnection(connectionId)).length > 0) return refuse("errors.connectionMoving");
    await store.removeConnection(connectionId);
}

// --- Machines -----------------------------------------------------------------

/** A machine as the list shows it: the engine's reading and what Polaris keeps beside it. */
export interface MachineView extends InstanceSummary {
    /** Pauses by itself after this many minutes unused; null for never. */
    readonly idleMinutes: number | null;
    /** When it will pause if nobody uses it until then. */
    readonly pausesAt: string | null;
    /** Paused because nobody used it, so working in it brings it back. */
    readonly pausedIdle: boolean;
    /** On its way to another server; null while it is not. */
    readonly moving: { readonly to: string; readonly mode: MoveMode; readonly stage: MoveStage; readonly bytes: number } | null;
}

export async function listInstances(connectionId: string): Promise<MachineView[]> {
    await requireUse();
    const [instances, idle, moves] = await Promise.all([
        withEngine(connectionId, (engine) => engine.listInstances()),
        life.listIdle(connectionId),
        ofConnection(connectionId)
    ]);
    const leaving = new Map(moves.filter((one) => one.from_connection === connectionId).map((one) => [one.instance, one]));
    // Half of a machine until it is all here: it is listed where it comes from.
    const arriving = new Set(moves.filter((one) => one.to_connection === connectionId).map((one) => one.instance));
    const names = leaving.size > 0 ? new Map((await store.listConnections()).map((row) => [row.id, row.name])) : null;
    const policies = new Map(idle.map((row) => [row.instance, row]));
    return instances.filter((one) => !arriving.has(one.name)).map((one) => {
        const policy = policies.get(one.name);
        const move = leaving.get(one.name);
        return {
            ...one,
            idleMinutes: policy?.minutes ?? null,
            pausesAt: policy && one.running ? new Date(policy.active_at.getTime() + policy.minutes * 60_000).toISOString() : null,
            pausedIdle: Boolean(policy?.paused_at) && one.status === "Frozen",
            moving: move ? { to: names?.get(move.to_connection) ?? "", mode: move.mode, stage: move.stage, bytes: move.bytes } : null
        };
    });
}

export async function createInstance(input: CreateInput): Promise<void> {
    const user = await requireManage();
    await machines.create(user.id, input);
    if (catalogEntry(input.image)?.family === "windows" && (input.productKey || input.kmsHost)) {
        await saveLicenseFor(input.connectionId, input.name, input.productKey ?? null, input.kmsHost ?? null);
    }
    if (input.idleMinutes) await life.saveIdle(input.connectionId, input.name, input.idleMinutes);
}

export async function power(connectionId: string, name: string, action: PowerAction, force: boolean): Promise<void> {
    const user = await requireUse();
    await machines.power(user.id, { connectionId, name }, action, force);
}

export async function copyInstance(target: machines.Target, to: string, snapshot: string | null): Promise<void> {
    await machines.copy((await requireManage()).id, target, to, snapshot);
}

/** How the machine would go to another server, and what is in the way. */
export async function planMove(target: machines.Target, toConnectionId: string): Promise<MovePlan> {
    await requireManage();
    return moves.plan(target, toConnectionId);
}

export async function moveInstance(target: machines.Target, toConnectionId: string, mode: MoveMode): Promise<void> {
    await moves.start((await requireManage()).id, target, toConnectionId, mode);
}

export async function resizeInstance(input: ResizeInput): Promise<void> {
    await machines.resize((await requireManage()).id, input);
}

export async function scheduleSnapshots(input: ScheduleInput): Promise<void> {
    await machines.schedule((await requireManage()).id, input);
}

/** Pause it by itself after this long unused, or never. */
export async function setIdle(target: machines.Target, minutes: number | null): Promise<void> {
    await requireManage();
    if (!(await store.findConnection(target.connectionId))) return refuse("errors.connectionGone");
    if (minutes === null) await life.forgetIdle(target.connectionId, target.name);
    else await life.saveIdle(target.connectionId, target.name, minutes);
}

export async function deleteInstance(connectionId: string, name: string): Promise<void> {
    await machines.remove((await requireManage()).id, { connectionId, name });
}

/** Its ports on addresses of their own, of those the reader opened. */
export async function ports(target: machines.Target) {
    const user = await requireManage();
    const own = (await listShares(target.connectionId, target.name)).filter((one) => one.owner_id === user.id);
    return host.machinePorts.portsOf(own.map((one) => one.share_id));
}

export async function openPort(target: machines.Target, input: unknown): Promise<{ readonly error: string | null }> {
    return shares.open((await requireManage()).id, target, input);
}

export async function closePort(target: machines.Target, shareId: string): Promise<{ readonly error: string | null }> {
    const user = await requireManage();
    const row = (await listShares(target.connectionId, target.name)).find((one) => one.share_id === shareId && one.owner_id === user.id);
    return { error: row ? await shares.close(user.id, row) : null };
}

export async function usage(connectionId: string, name: string): Promise<InstanceUsage> {
    await requireUse();
    return withEngine(connectionId, (engine) => engine.usage(name));
}

export async function snapshots(connectionId: string, name: string) {
    await requireUse();
    return withEngine(connectionId, (engine) => engine.listSnapshots(name));
}

export async function snapshotAction(connectionId: string, name: string, snapshot: string, action: "create" | "restore" | "delete"): Promise<void> {
    await machines.snapshot((await requireManage()).id, { connectionId, name }, snapshot, action);
}

// Whoever works inside a machine does it as its administrator: these need
// `manage`, as creating one does, and never the permission that only runs them.

export async function runCommand(target: machines.Target, command: string) {
    return machines.run((await requireManage()).id, target, command, machines.COMMAND_SECONDS.default);
}

export async function readPath(target: machines.Target, path: string) {
    await requireManage();
    return machines.readPath(target, path);
}

export async function writeFile(target: machines.Target, path: string, content: Uint8Array): Promise<void> {
    await machines.writeFile((await requireManage()).id, target, path, content);
}

export async function deleteFile(target: machines.Target, path: string): Promise<void> {
    await machines.deleteFile((await requireManage()).id, target, path);
}

/** Its console is open: count it as in use, so it is not paused under somebody. */
export async function stayAwake(target: machines.Target): Promise<void> {
    await requireUse();
    await life.touchIdle(target.connectionId, target.name);
}

export interface OperationView {
    readonly id: string;
    readonly connection: string;
    readonly instance: string;
    readonly action: string;
    readonly subject: string | null;
    /** Null when Polaris did it by itself, or the account is gone. */
    readonly by: string | null;
    readonly automatic: boolean;
    readonly status: life.OperationStatus;
    readonly failure: string | null;
    readonly startedAt: string;
    readonly finishedAt: string | null;
}

/** What was done to the machines and by whom, newest first, a page at a time. */
export async function operations(filter: Parameters<typeof life.listOperations>[0]): Promise<{ operations: OperationView[]; more: boolean }> {
    await requireUse();
    const [found, connections] = await Promise.all([life.listOperations(filter), store.listConnections()]);
    const page = found.slice(0, life.OPERATIONS_PAGE);
    const ids = [...new Set(page.flatMap((row) => row.actor_id ?? []))];
    const people = new Map((await host.calendarHost.peopleByIds(ids)).map((one) => [one.id, one.name]));
    const names = new Map(connections.map((row) => [row.id, row.name]));
    return {
        more: found.length > page.length,
        operations: page.map((row) => ({
            id: row.id,
            connection: names.get(row.connection_id) ?? "",
            instance: row.instance,
            action: row.action,
            subject: row.subject,
            by: row.actor_id ? (people.get(row.actor_id) ?? null) : null,
            automatic: row.actor_id === null,
            status: row.status,
            failure: row.failure,
            startedAt: row.started_at.toISOString(),
            finishedAt: row.finished_at?.toISOString() ?? null
        }))
    };
}

export async function consoleLog(connectionId: string, name: string): Promise<string> {
    await requireUse();
    return withEngine(connectionId, (engine) => engine.consoleLog(name));
}

/** The machine's screen as a data URL, or null where it has none (a container). */
export async function screen(connectionId: string, name: string): Promise<string | null> {
    await requireUse();
    const png = await withEngine(connectionId, (engine) => engine.screen(name));
    return png ? `data:image/png;base64,${Buffer.from(png).toString("base64")}` : null;
}

/**
 * A one-shot ticket for the machine's console in Polaris's terminal: `incus
 * console` run as root on the server it lives on, over that server's SSH
 * session. Only for a connection through an enrolled server, and only for the
 * account whose server it is - the same rule a root shell there follows.
 */
export async function consoleTicket(connectionId: string, name: string): Promise<string> {
    const user = await requireUse();
    const row = await store.findConnection(connectionId);
    if (!row) return refuse("errors.connectionGone");
    if (!row.host_id) return refuse("errors.consoleNeedsServer");
    // Paused for being idle: opening its console is using it. Off or paused by
    // somebody, the console still opens and shows it as it is.
    await machines.wake({ connectionId, name }).catch(() => {});
    const ticket = await host.terminalService.mintHostCommandTicket(user.id, row.host_id, ["incus", "console", "--project", row.project, name]);
    if (!ticket) return refuse("errors.consoleNotYours");
    return ticket;
}

export async function isoVolumes(connectionId: string) {
    await requireUse();
    const [volumes, imports] = await Promise.all([withEngine(connectionId, (engine) => engine.listIsoVolumes()), store.recentImports(connectionId)]);
    return {
        volumes,
        imports: imports.map((row) => ({ id: row.id, name: row.name, status: row.status, failed: row.failure !== null, startedAt: row.started_at.toISOString() }))
    };
}

/** The most an installer ISO may be. */
const MAX_ISO = 16 * 1024 * 1024 * 1024;

/**
 * Bring an installer ISO in from a link, in the background: read through the
 * host's guarded fetch (public addresses only, every redirect checked) and
 * streamed into the hypervisor, never held in memory or on Polaris's disk.
 */
export async function importIso(connectionId: string, name: string, url: string): Promise<void> {
    const user = await requireManage();
    if (!(await store.findConnection(connectionId))) return refuse("errors.connectionGone");
    if (!(await host.safeFetch.safeUrl(url))) return refuse("errors.badLink");
    const id = await store.startImport(connectionId, name, user.id);
    void (async () => {
        let failure: string | null = null;
        try {
            const response = await host.safeFetch.configuredRequest(url, { method: "GET", timeoutMs: 6 * 60 * 60_000 }, { allowPrivate: false });
            const size = Number(response.headers.get("content-length") ?? "") || null;
            if (!response.ok || !response.body) failure = "download";
            else if (size !== null && size > MAX_ISO) failure = "tooLarge";
            else {
                const body = response.body as unknown as AsyncIterable<Uint8Array>;
                await withEngine(connectionId, (engine) => engine.importIso(name, capped(body, MAX_ISO), size));
            }
        } catch (caught) {
            failure = caught instanceof EngineError ? caught.code : "download";
            console.error("polaris: an ISO import failed:", caught instanceof Error ? caught.name : "error");
        }
        await store.finishImport(id, failure).catch(() => {});
    })();
}

async function* capped(body: AsyncIterable<Uint8Array>, max: number): AsyncIterable<Uint8Array> {
    let total = 0;
    for await (const chunk of body) {
        total += chunk.length;
        if (total > max) throw new Error("too large");
        yield chunk;
    }
}

// --- Windows licenses ---------------------------------------------------------

async function saveLicenseFor(connectionId: string, instance: string, productKey: string | null, kmsHost: string | null): Promise<void> {
    const sealed = productKey ? await sealSecret(productKey) : null;
    await store.saveLicense(connectionId, instance, sealed, kmsHost);
}

/** The license kept beside a Windows machine: the key shown only to who may manage. */
export async function license(connectionId: string, instance: string): Promise<{ productKey: string | null; kmsHost: string | null }> {
    await requireManage();
    const row = await store.findLicense(connectionId, instance);
    if (!row) return { productKey: null, kmsHost: null };
    return { productKey: row.product_key_sealed ? await openSecret(row.product_key_sealed) : null, kmsHost: row.kms_host };
}

export async function saveLicense(connectionId: string, instance: string, productKey: string | null, kmsHost: string | null): Promise<void> {
    await requireManage();
    if (!(await store.findConnection(connectionId))) return refuse("errors.connectionGone");
    await saveLicenseFor(connectionId, instance, productKey, kmsHost);
}
