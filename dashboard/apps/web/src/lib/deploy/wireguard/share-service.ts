/**
 * Port sharing: any port of a computer or a server on a public address, the way
 * ngrok, bore or zrok share one (docs/port-sharing.md).
 *
 * A share is half a tunnel. Its public end is the same polaris-tunnel container a
 * tunnel's is, on one of the owner's public servers; its other end runs wherever the
 * port is - the CLI or the desktop app on somebody's computer, or a container on one
 * of the owner's servers. The sharing end makes its own key pair and sends only the
 * public half, so its private key never leaves the machine it runs on.
 *
 * HTTP shares get `<name>.<deploy zone>` on this Polaris's own edge (the deploy
 * zone's wildcard points here); TCP and UDP shares get a port on the public server.
 * A temporary share ends with the process that opened it: once its heartbeats stop
 * for `SHARE_STALE_SECONDS`, the sweep takes it down.
 */

import { isIPv4 } from "node:net";
import { prisma } from "@polaris/db";
import * as wg from "./tunnel-config";
import { getPorts } from "@/lib/deploy/runtime";
import { edgeHostnameTaken } from "@/lib/app-edge";
import { deployHostname } from "@/lib/domain-zones";
import { rateLimit } from "@/lib/rate-limit-service";
import { writeDynamicFile } from "@/lib/traefik-dynamic";
import { getOrCreateLocalTarget } from "@/lib/deploy-target-service";
import { hashLinkPassword, verifyLinkPassword } from "@polaris/core/link-password";
import { SHARE_ROUTE_FILE, renderShareRoutes, type ShareRoute } from "./share-routes";
import {
    endGone,
    ensureEdge,
    homeEndpointHost,
    openKey,
    readEnds,
    sealKey,
    up,
    type EndTarget,
    type TunnelStatus
} from "./tunnel-service";
import {
    SHARE_HEARTBEAT_SECONDS,
    SHARE_LOCAL_ADDRESS,
    SHARE_SERVER_ADDRESS,
    SHARE_STALE_SECONDS,
    SHARE_TUNNEL_PORT,
    renderShareLocalConfig,
    renderSharePublicConfig,
    shareNameSchema,
    type ShareAccess,
    type ShareOpened,
    type ShareOrigin,
    type ShareProtocol
} from "@polaris/core";

/** Docker's host gateway, as the deploy specs name it. */
const HOST_GATEWAY = "host.docker.internal:host-gateway";

/** The first and last public port a TCP or UDP share is given on a server. */
export const FIRST_SHARE_PORT = 41000;
export const LAST_SHARE_PORT = 41999;

/** Shares one owner may hold at once, and how many they may open per hour. */
export const MAX_SHARES_PER_OWNER = 20;
const OPENS_PER_HOUR = 60;

export type ShareRefusalCode =
    | "notFound"
    | "noServer"
    | "httpHere"
    | "noDomain"
    | "nameTaken"
    | "name"
    | "notMember"
    | "pickOrg"
    | "tooMany"
    | "slowDown"
    | "full"
    | "noAddress"
    | "unreachable"
    | "edge"
    | "leftover";

/** A refusal the reader is shown, by code; its sentence lives in the catalogs and,
 *  for the CLI, in `SHARE_REFUSAL_WORDS`. */
export class ShareRefusal extends Error {
    public constructor(
        public readonly code: ShareRefusalCode,
        public readonly params: Record<string, string> = {}
    ) {
        super(code);
        this.name = "ShareRefusal";
    }
}

/** What the CLI prints for a refusal: it has no catalogs of its own. */
export const SHARE_REFUSAL_WORDS: Record<ShareRefusalCode, string> = {
    notFound: "This share no longer exists.",
    noServer: "That server is not one of yours.",
    httpHere:
        "HTTP shares are served on this Polaris's own domain. Leave out --server, or share over --tcp.",
    noDomain:
        "This Polaris has no domain for shares yet. Set one up in Settings > Domains, or share over --tcp.",
    nameTaken: "That name is already in use. Pick another, or leave out --name.",
    name: "Use 3 to 40 lowercase letters, digits or hyphens for the name.",
    notMember: "You are not a member of that organization.",
    pickOrg: "You are in more than one organization. Name one with --org ID.",
    tooMany: `You already have ${MAX_SHARES_PER_OWNER} shares. Stop one first.`,
    slowDown: "Too many shares opened in the last hour. Try again later.",
    full: "No free share port is left on that server.",
    noAddress: "The public address of that server is not known yet.",
    unreachable: "That server cannot be reached right now.",
    edge: "That server's edge does not take routes from Polaris yet. Set it up again from Servers.",
    leftover: "The share was stopped, but {servers} could not be cleaned up. Stop it again once it is back."
};

export interface ShareView {
    readonly id: string;
    readonly name: string;
    readonly protocol: ShareProtocol;
    readonly address: string | null;
    readonly localPort: number;
    readonly access: ShareAccess;
    readonly origin: ShareOrigin;
    readonly originLabel: string;
    /** The port of a machine that server runs, not of the server itself. */
    readonly ofMachine: boolean;
    readonly publicServer: { id: string; name: string };
    readonly temporary: boolean;
    readonly expiresAt: string | null;
    readonly lastSeenAt: string;
    readonly createdAt: string;
}

const TARGET_SELECT = {
    id: true,
    name: true,
    kind: true,
    hostId: true,
    runtime: true,
    proxyNetwork: true,
    host: { select: { address: true } }
} as const;

const SHARE_SELECT = {
    id: true,
    ownerId: true,
    name: true,
    protocol: true,
    hostname: true,
    publicPort: true,
    listenPort: true,
    localPort: true,
    access: true,
    origin: true,
    originLabel: true,
    originHost: true,
    temporary: true,
    expiresAt: true,
    lastSeenAt: true,
    createdAt: true,
    publicKey: true,
    privateKeySealed: true,
    peerPublicKey: true,
    peerPrivateKeySealed: true,
    publicTarget: { select: TARGET_SELECT },
    originTarget: { select: TARGET_SELECT }
} as const;

type ShareRow = NonNullable<Awaited<ReturnType<typeof findShare>>>;

function findShare(ownerId: string, id: string) {
    return prisma.portShare.findFirst({ where: { id, ownerId }, select: SHARE_SELECT });
}

async function loadShare(ownerId: string, id: string): Promise<ShareRow> {
    const row = await findShare(ownerId, id);
    if (!row) throw new ShareRefusal("notFound");
    return row;
}

/** Where visitors reach a share: its HTTPS address, or the server's host:port. */
async function addressOf(row: {
    protocol: string;
    hostname: string | null;
    publicPort: number | null;
    publicTarget: { kind: string; host: { address: string } | null };
}): Promise<string | null> {
    if (row.protocol === "http") return row.hostname ? `https://${row.hostname}` : null;
    const host = await publicHostOf(row.publicTarget);
    if (!host || row.publicPort === null) return null;
    return `${host.includes(":") ? `[${host}]` : host}:${row.publicPort}`;
}

async function publicHostOf(target: {
    kind: string;
    host: { address: string } | null;
}): Promise<string | null> {
    return target.kind === "local" ? homeEndpointHost() : (target.host?.address ?? null);
}

function toView(row: ShareRow, address: string | null): ShareView {
    return {
        id: row.id,
        name: row.name,
        protocol: row.protocol as ShareProtocol,
        address,
        localPort: row.localPort,
        access: row.access as ShareAccess,
        origin: row.origin as ShareOrigin,
        originLabel: row.originLabel,
        ofMachine: row.originHost !== null,
        publicServer: { id: row.publicTarget.id, name: row.publicTarget.name },
        temporary: row.temporary,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        lastSeenAt: row.lastSeenAt.toISOString(),
        createdAt: row.createdAt.toISOString()
    };
}

/** The owner's shares, newest first; only these of them when `ids` is given. */
export async function listShares(ownerId: string, ids?: readonly string[]): Promise<ShareView[]> {
    const rows = await prisma.portShare.findMany({
        // A site's tunnel is managed from its site, not from the list of shares.
        where: { ownerId, site: { is: null }, ...(ids ? { id: { in: [...ids] } } : {}) },
        orderBy: { createdAt: "desc" },
        take: 200,
        select: SHARE_SELECT
    });
    // One address lookup for this machine, however many shares it carries.
    const home = rows.some((row) => row.publicTarget.kind === "local")
        ? await homeEndpointHost()
        : null;
    return rows.map((row) => {
        const host = row.publicTarget.kind === "local" ? home : (row.publicTarget.host?.address ?? null);
        const address =
            row.protocol === "http"
                ? row.hostname
                    ? `https://${row.hostname}`
                    : null
                : host && row.publicPort !== null
                  ? `${host.includes(":") ? `[${host}]` : host}:${row.publicPort}`
                  : null;
        return toView(row, address);
    });
}

export interface OpenShareInput {
    readonly port: number;
    readonly protocol: ShareProtocol;
    readonly name?: string;
    readonly access: ShareAccess;
    readonly password?: string;
    readonly orgId?: string;
    readonly expiresIn?: number;
    readonly keep: boolean;
    readonly serverId?: string;
    readonly origin: ShareOrigin;
    readonly originLabel: string;
    /** The sharing end's public key. Absent for a server share: Polaris makes both. */
    readonly publicKey?: string;
    /** For a server share: the server whose port is shared. */
    readonly originServerId?: string;
    /** The address the port is on, for a machine that server runs. */
    readonly originHost?: string;
    /** Set when the share is the tunnel of a protected site: named after the site, no
     *  hostname of its own (the site's route reaches it), and not counted against the
     *  owner's cap of shares. */
    readonly siteId?: string;
}

/** A site tunnel's share name: `site-` and the last twelve hex digits of the site id. */
export function siteShareName(siteId: string): string {
    return `site-${siteId.replace(/[^a-f0-9]/gi, "").slice(-12).toLowerCase()}`;
}

/** The lowest free port in a range, or null. */
function lowestFree(used: Iterable<number | null>, first: number, last: number): number | null {
    const taken = new Set(used);
    for (let port = first; port <= last; port += 1) if (!taken.has(port)) return port;
    return null;
}

/** A name nobody picked: `s-` and eight random base-36 characters. */
function randomName(): string {
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    return `s-${[...bytes].map((byte) => alphabet[byte % alphabet.length]).join("")}`;
}

/** Open a share and bring its public end up (and its sharing end, for a server). */
export async function openShare(ownerId: string, input: OpenShareInput): Promise<ShareOpened> {
    const opens = await rateLimit(`port-share-open:${ownerId}`, OPENS_PER_HOUR, 3_600_000);
    if (!opens.ok) throw new ShareRefusal("slowDown");
    const held = await prisma.portShare.count({ where: { ownerId, site: { is: null } } });
    if (held >= MAX_SHARES_PER_OWNER && !input.siteId) throw new ShareRefusal("tooMany");

    const target = input.serverId
        ? await prisma.deployTarget.findFirst({
              where: { id: input.serverId, ownerId },
              select: { id: true, kind: true }
          })
        : await getOrCreateLocalTarget(ownerId);
    if (!target) throw new ShareRefusal("noServer");
    // The deploy zone's wildcard points at this machine, so that is the only edge a
    // share's hostname reaches.
    if (input.protocol === "http" && target.kind !== "local") throw new ShareRefusal("httpHere");

    if (input.originHost !== undefined && !isIPv4(input.originHost)) throw new ShareRefusal("unreachable");
    let originTargetId: string | null = null;
    if (input.origin === "server") {
        const origin = await prisma.deployTarget.findFirst({
            where: { id: input.originServerId ?? "", ownerId },
            select: { id: true }
        });
        if (!origin) throw new ShareRefusal("noServer");
        originTargetId = origin.id;
    }

    let orgId: string | null = null;
    if (input.access === "org") {
        // Named, it must be one of theirs; left out, it is their only one.
        const memberships = await prisma.organizationMember.findMany({
            where: { userId: ownerId, ...(input.orgId ? { orgId: input.orgId } : {}) },
            select: { orgId: true },
            take: 2
        });
        if (memberships.length === 0) throw new ShareRefusal("notMember");
        if (memberships.length > 1) throw new ShareRefusal("pickOrg");
        orgId = memberships[0]!.orgId;
    }

    const named = input.name !== undefined || input.siteId !== undefined;
    const parsedName = input.siteId
        ? { success: true as const, data: siteShareName(input.siteId) }
        : shareNameSchema.safeParse(input.name ?? randomName());
    if (!parsedName.success) throw new ShareRefusal("name");
    const name = parsedName.data;
    let hostname: string | null = null;
    if (input.protocol === "http" && !input.siteId) {
        const minted = await deployHostname(name, { subdomain: name });
        if (typeof minted === "string") throw new ShareRefusal(minted === "bad-name" ? "name" : "noDomain");
        hostname = minted.hostname;
    }
    const nameUsed = await prisma.portShare.findFirst({
        where: { OR: [{ name }, ...(hostname ? [{ hostname }] : [])] },
        select: { id: true }
    });
    if (nameUsed || (hostname && (await edgeHostnameTaken(hostname))))
        throw new ShareRefusal(named ? "nameTaken" : "full");

    const serverPair = wg.generateKeyPair();
    const peerPair = input.publicKey ? null : wg.generateKeyPair();
    const peerPublicKey = input.publicKey ?? peerPair!.publicKey;
    const passwordHash =
        input.access === "password" && input.password ? await hashLinkPassword(input.password) : null;

    // Two opens at once can pick the same port; the unique indexes refuse the second,
    // and it picks again.
    let created: { id: string } | null = null;
    for (let attempt = 0; attempt < 3 && !created; attempt += 1) {
        const [tunnelPorts, shares] = await Promise.all([
            prisma.wireguardTunnel.findMany({
                where: { publicTargetId: target.id },
                select: { listenPort: true },
                take: 1000
            }),
            prisma.portShare.findMany({
                where: { publicTargetId: target.id },
                select: { listenPort: true, publicPort: true },
                take: 2000
            })
        ]);
        const listenPort = lowestFree(
            [...tunnelPorts.map((row) => row.listenPort), ...shares.map((row) => row.listenPort)],
            wg.FIRST_LISTEN_PORT,
            wg.LAST_LISTEN_PORT
        );
        const publicPort =
            input.protocol === "http"
                ? null
                : lowestFree(
                      shares.map((row) => row.publicPort),
                      FIRST_SHARE_PORT,
                      LAST_SHARE_PORT
                  );
        if (listenPort === null || (input.protocol !== "http" && publicPort === null))
            throw new ShareRefusal("full");
        try {
            created = await prisma.portShare.create({
                data: {
                    ownerId,
                    name,
                    protocol: input.protocol,
                    hostname,
                    publicPort,
                    publicTargetId: target.id,
                    listenPort,
                    localPort: input.port,
                    origin: input.origin,
                    originLabel: input.originLabel,
                    originTargetId,
                    originHost: originTargetId ? (input.originHost ?? null) : null,
                    access: input.access,
                    passwordHash,
                    orgId,
                    temporary: input.origin !== "server" && !input.keep,
                    expiresAt: input.expiresIn ? new Date(Date.now() + input.expiresIn * 1000) : null,
                    publicKey: serverPair.publicKey,
                    privateKeySealed: sealKey(serverPair.privateKey),
                    peerPublicKey,
                    peerPrivateKeySealed: peerPair ? sealKey(peerPair.privateKey) : ""
                },
                select: { id: true }
            });
        } catch (error) {
            if ((error as { code?: string }).code !== "P2002") throw error;
            const again = await prisma.portShare.findFirst({
                where: { OR: [{ name }, ...(hostname ? [{ hostname }] : [])] },
                select: { id: true }
            });
            if (again) throw new ShareRefusal("nameTaken");
        }
    }
    if (!created) throw new ShareRefusal("full");

    try {
        const row = await loadShare(ownerId, created.id);
        const endpoint = await bringUp(row);
        return {
            id: row.id,
            name: row.name,
            protocol: row.protocol as ShareProtocol,
            address: (await addressOf(row)) ?? "",
            endpoint,
            serverPublicKey: row.publicKey,
            localAddress: SHARE_LOCAL_ADDRESS,
            serverAddress: SHARE_SERVER_ADDRESS,
            expiresAt: row.expiresAt?.toISOString() ?? null,
            temporary: row.temporary,
            heartbeatSeconds: SHARE_HEARTBEAT_SECONDS
        };
    } catch (error) {
        // Half a share is worse than none.
        await stopShare(ownerId, created.id).catch(() => undefined);
        throw error;
    }
}

/** Where the sharing end dials: the public server's address and listen port. */
async function endpointOf(row: ShareRow): Promise<string> {
    const host = await publicHostOf(row.publicTarget);
    if (!host) throw new ShareRefusal("noAddress");
    return `${host.includes(":") ? `[${host}]` : host}:${row.listenPort}`;
}

/**
 * What the connector of a site's tunnel needs to dial the public end: where, with whose
 * public key, and its own private key. Polaris made that key pair (the connector is a
 * plain command, not a signed-in CLI), so the private half is opened here for the owner
 * of the site only; null when the share is not that owner's or is not a site's.
 */
export async function siteConnectorKeys(
    ownerId: string,
    id: string
): Promise<{ endpoint: string; serverPublicKey: string; privateKey: string } | null> {
    const row = await prisma.portShare.findFirst({
        where: { id, ownerId, site: { isNot: null } },
        select: {
            listenPort: true,
            publicKey: true,
            peerPrivateKeySealed: true,
            publicTarget: { select: TARGET_SELECT }
        }
    });
    if (!row || !row.peerPrivateKeySealed) return null;
    const host = await publicHostOf(row.publicTarget);
    if (!host) return null;
    return {
        endpoint: `${host.includes(":") ? `[${host}]` : host}:${row.listenPort}`,
        serverPublicKey: row.publicKey,
        privateKey: openKey(row.peerPrivateKeySealed)
    };
}

/** Start the public end (and the sharing end of a server share), then the route. */
async function bringUp(row: ShareRow): Promise<string> {
    const endpoint = await endpointOf(row);
    const target = row.publicTarget;
    if (target.kind !== "local" && target.hostId)
        await ensureEdge(target.hostId, row.ownerId, target.proxyNetwork);
    const protocol = row.protocol as ShareProtocol;
    const bindPort = protocol === "http" ? SHARE_TUNNEL_PORT : row.publicPort!;
    await up(target, row.ownerId, {
        tunnelId: row.id,
        end: "public",
        config: renderSharePublicConfig({
            privateKey: openKey(row.privateKeySealed),
            peerPublicKey: row.peerPublicKey,
            listenPort: row.listenPort,
            protocol,
            bindPort
        }),
        networks: [target.proxyNetwork],
        listenPort: row.listenPort,
        extraPorts:
            protocol === "http"
                ? []
                : [{ host: bindPort, container: bindPort, protocol: protocol === "udp" ? "udp" : "tcp" }]
    });
    await bringUpOrigin(row, endpoint);
    if (protocol === "http") await publishShareRoutes();
    return endpoint;
}

/** Start the sharing end of a server share. */
async function bringUpOrigin(row: ShareRow, endpoint: string): Promise<void> {
    if (!row.originTarget || !row.peerPrivateKeySealed) return;
    // Both ends on one server find each other on its own network: its public address
    // may not lead back to it from inside, as behind most home routers.
    const dial =
        row.originTarget.id === row.publicTarget.id
            ? `${wg.endNames(row.id, "public").helper}:${row.listenPort}`
            : endpoint;
    // A machine's port is reached at the machine's address. One of the server itself goes
    // through Docker's host gateway: the service has to listen on more than 127.0.0.1 there.
    const own = row.originHost === null;
    await up(row.originTarget, row.ownerId, {
        tunnelId: row.id,
        end: "nat",
        config: renderShareLocalConfig({
            privateKey: openKey(row.peerPrivateKeySealed),
            serverPublicKey: row.publicKey,
            endpoint: dial,
            protocol: row.protocol as ShareProtocol,
            localPort: row.localPort,
            targetHost: row.originHost ?? "host.docker.internal"
        }),
        networks: [row.originTarget.proxyNetwork],
        ...(own ? { extraHosts: [HOST_GATEWAY], hostAlias: "host.docker.internal" } : {}),
        status: false
    });
}

/**
 * A machine whose port is shared has another address, or runs on another server now.
 * Its address on the internet stays: the new end starts first and takes over, and only
 * then is the old one removed.
 */
export async function moveShareOrigin(
    ownerId: string,
    id: string,
    to: { readonly serverId: string; readonly host: string }
): Promise<void> {
    if (!isIPv4(to.host)) throw new ShareRefusal("unreachable");
    const before = await loadShare(ownerId, id);
    if (!before.originTarget || before.originHost === null) throw new ShareRefusal("notFound");
    const server = await prisma.deployTarget.findFirst({
        where: { id: to.serverId, ownerId },
        select: { id: true }
    });
    if (!server) throw new ShareRefusal("noServer");
    const place = (originTargetId: string, originHost: string | null) =>
        prisma.portShare.updateMany({ where: { id, ownerId }, data: { originTargetId, originHost } });
    await place(server.id, to.host);
    try {
        const row = await loadShare(ownerId, id);
        await bringUpOrigin(row, await endpointOf(row));
    } catch (error) {
        // Left as it was, so the next look finds it still to be done.
        await place(before.originTarget.id, before.originHost);
        throw error;
    }
    if (before.originTarget.id === server.id) return;
    // The server it left may be the reason it moved: an end left there has lost its place.
    try {
        const ports = await getPorts(before.originTarget, ownerId);
        try {
            await ports.composeDown(wg.endNames(id, "nat").project);
        } finally {
            await ports.dispose();
        }
    } catch (error) {
        console.error("[shares] removing the end a machine left behind failed", error);
    }
}

/**
 * Stop a share: its ends, its route, its row. The row goes only once nothing is
 * left anywhere; while a server is unreachable it stays, and the refusal names it.
 */
export async function stopShare(ownerId: string, id: string): Promise<void> {
    const row = await loadShare(ownerId, id);
    const left: string[] = [];
    const ends: [EndTarget, "public" | "nat"][] = [[row.publicTarget, "public"]];
    if (row.originTarget) ends.push([row.originTarget, "nat"]);
    for (const [target, end] of ends) {
        const ports = await getPorts(target, ownerId).catch(() => null);
        if (!ports) {
            left.push(target.name);
            continue;
        }
        try {
            await ports.composeDown(wg.endNames(id, end).project);
        } catch (error) {
            if (!(await endGone(ports, id, end))) {
                console.error(`[shares] stopping the ${end} end failed`, error);
                left.push(target.name);
            }
        } finally {
            await ports.dispose();
        }
    }
    if (left.length > 0) throw new ShareRefusal("leftover", { servers: [...new Set(left)].join(", ") });
    await prisma.portShare.deleteMany({ where: { id, ownerId } });
    if (row.protocol === "http") {
        try {
            await publishShareRoutes();
        } catch (error) {
            console.error("[shares] rewriting the edge routes failed", error);
        }
    }
}

/**
 * A heartbeat from the sharing end. Answers where it should dial now: the public
 * end may have moved behind the backup relay since it started.
 */
export async function heartbeatShare(
    ownerId: string,
    id: string
): Promise<{ alive: boolean; endpoint: string | null }> {
    const row = await findShare(ownerId, id);
    if (!row) return { alive: false, endpoint: null };
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
        await stopShare(ownerId, id).catch(() => undefined);
        return { alive: false, endpoint: null };
    }
    await prisma.portShare.updateMany({ where: { id, ownerId }, data: { lastSeenAt: new Date() } });
    return { alive: true, endpoint: await endpointOf(row).catch(() => null) };
}

/** The live state of the owner's shares, read from each public end. */
export async function readShareStatuses(
    ownerId: string,
    ids: readonly string[],
    now = Date.now()
): Promise<Record<string, TunnelStatus>> {
    const rows = await prisma.portShare.findMany({
        where: { id: { in: [...ids] }, ownerId },
        select: { id: true, peerPublicKey: true, publicTarget: { select: TARGET_SELECT } },
        take: 200
    });
    const statuses: Record<string, TunnelStatus> = {};
    await readEnds(
        ownerId,
        rows.map((row) => ({
            id: row.id,
            target: row.publicTarget,
            helper: wg.endNames(row.id, "public").helper,
            peer: row.peerPublicKey
        })),
        now,
        statuses
    );
    for (const row of rows)
        statuses[row.id] ??= { health: "unknown", lastHandshake: 0, rxBytes: 0, txBytes: 0 };
    return statuses;
}

/** Rewrite this machine's share routes file from the database. */
export async function publishShareRoutes(): Promise<void> {
    const rows = await prisma.portShare.findMany({
        where: { protocol: "http", hostname: { not: null }, publicTarget: { kind: "local" } },
        select: { id: true, hostname: true, access: true },
        orderBy: { createdAt: "asc" },
        take: 2000
    });
    const [{ dashboardOrigin }, { appBaseUrl }, { edgeLoginKeys }] = await Promise.all([
        import("@/lib/domain-edge"),
        import("@/lib/domain-service"),
        import("@/lib/edge-signing-key")
    ]);
    const needsLogin = rows.some((row) => row.access === "org");
    const routes: ShareRoute[] = rows.map((row) => ({
        id: row.id,
        hostname: row.hostname!,
        access: row.access as ShareAccess
    }));
    await writeDynamicFile(
        SHARE_ROUTE_FILE,
        renderShareRoutes(routes, {
            dashboardOrigin: dashboardOrigin(),
            guardOrigin: process.env.POLARIS_EDGE_GUARD_URL ?? "http://polaris-edge-guard:8080",
            loginUrl: needsLogin ? await appBaseUrl() : "",
            loginKeys: needsLogin ? await edgeLoginKeys() : []
        })
    );
}

/** The share an HTTP address belongs to, for the sign-in hop. */
export async function shareForHost(
    host: string
): Promise<{ id: string; access: string; orgId: string | null; ownerId: string } | null> {
    return prisma.portShare.findFirst({
        where: { hostname: host.toLowerCase(), protocol: "http" },
        select: { id: true, access: true, orgId: true, ownerId: true }
    });
}

/**
 * The sign-in hop's target, when it is an org-only share's address: the same
 * absolute-URL check the app addresses get, so the hop can never redirect anywhere
 * Polaris does not route.
 */
export async function routedShareTarget(raw: unknown): Promise<{
    readonly url: URL;
    readonly share: { id: string; access: string; orgId: string | null; ownerId: string };
} | null> {
    const { parseEdgeTarget } = await import("@/lib/edge-switch");
    const url = parseEdgeTarget(raw);
    if (!url) return null;
    const share = await shareForHost(url.host);
    return share && share.access === "org" ? { url, share } : null;
}

/** Whether this user may open an org-only share: its owner, or a member of its org. */
export async function mayOpenShare(
    share: { access: string; orgId: string | null; ownerId: string },
    userId: string
): Promise<boolean> {
    if (share.ownerId === userId) return true;
    if (share.access !== "org" || !share.orgId) return share.access === "public";
    const member = await prisma.organizationMember.findFirst({
        where: { orgId: share.orgId, userId },
        select: { id: true }
    });
    return member !== null;
}

/** Credentials checked recently, so a page's every asset does not run scrypt. */
const GATE_CACHE_MS = 5 * 60_000;
const GATE_CACHE_MAX = 2000;
const gateCache = new Map<string, number>();

/**
 * The password gate's answer for one request: whether its HTTP Basic credentials
 * open the share. Any user name; the password is what is checked. Failures are
 * rate-limited per share and address, so the password cannot be guessed quickly.
 */
export async function checkShareGate(
    id: string,
    authorization: string | null,
    ip: string
): Promise<"open" | "ask" | "slow"> {
    const match = /^Basic ([A-Za-z0-9+/=]{1,800})$/.exec(authorization ?? "");
    if (!match) return "ask";
    const key = `${id}:${match[1]}`;
    const seen = gateCache.get(key);
    if (seen && seen > Date.now()) return "open";
    const limit = await rateLimit(`port-share-gate:${id}:${ip}`, 20, 60_000);
    if (!limit.ok) return "slow";
    const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
    const password = decoded.slice(decoded.indexOf(":") + 1);
    const share = await prisma.portShare.findUnique({
        where: { id },
        select: { access: true, passwordHash: true }
    });
    if (!share || share.access !== "password" || !share.passwordHash) return "ask";
    if (!(await verifyLinkPassword(password, share.passwordHash))) return "ask";
    if (gateCache.size >= GATE_CACHE_MAX) gateCache.delete(gateCache.keys().next().value!);
    gateCache.set(key, Date.now() + GATE_CACHE_MS);
    return "open";
}

/**
 * Take down every share that expired, and every temporary one whose sharing end
 * stopped calling in. Returns how many were stopped; one that cannot be cleaned up
 * is tried again on the next pass.
 */
export async function sweepShares(now = Date.now()): Promise<number> {
    const stale = new Date(now - SHARE_STALE_SECONDS * 1000);
    const rows = await prisma.portShare.findMany({
        where: {
            OR: [
                { expiresAt: { lte: new Date(now) } },
                { temporary: true, lastSeenAt: { lt: stale } }
            ]
        },
        select: { id: true, ownerId: true },
        take: 100
    });
    let stopped = 0;
    for (const row of rows) {
        await stopShare(row.ownerId, row.id).then(
            () => {
                stopped += 1;
            },
            (error: unknown) =>
                console.warn(
                    `polaris: share ${row.id} could not be stopped: ${error instanceof Error ? error.message : String(error)}`
                )
        );
    }
    return stopped;
}

/** Run the sweep every minute in this process. */
export function startShareSweep(): void {
    const pass = () =>
        void sweepShares().catch((error: unknown) =>
            console.error("polaris: the share sweep failed:", error)
        );
    pass();
    setInterval(pass, 60_000).unref();
}

/** The UDP and TCP ports this machine needs reachable for the shares it is the
 *  public end of: their listen ports, and the public ports of TCP/UDP shares. */
export async function homeSharePorts(): Promise<{ port: number; protocol: "tcp" | "udp" }[]> {
    const rows = await prisma.portShare.findMany({
        where: { publicTarget: { kind: "local" } },
        select: { listenPort: true, publicPort: true, protocol: true },
        take: 2000
    });
    return rows.flatMap((row) => [
        { port: row.listenPort, protocol: "udp" as const },
        ...(row.publicPort !== null
            ? [{ port: row.publicPort, protocol: row.protocol === "udp" ? ("udp" as const) : ("tcp" as const) }]
            : [])
    ]);
}
