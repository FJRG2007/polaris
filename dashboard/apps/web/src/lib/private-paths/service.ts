/**
 * Private paths, the half that makes them: the two ends of each, the wait until they
 * answer, and the pass that keeps every one that is needed up and takes away the rest.
 *
 * Server-only.
 */

import * as plan from "./plan";
import { PATH_PORTS } from "./ports";
import { isIP } from "node:net";
import { getPorts } from "@/lib/deploy/runtime";
import type { ComposeSpec, ComposeSpecService } from "@polaris/deploy";
import { prisma, type Prisma } from "@polaris/db";
import * as wg from "@/lib/deploy/wireguard/tunnel-config";
import * as tunnels from "@/lib/deploy/wireguard/tunnel-service";
import { networksForService } from "@/lib/deploy/service-networks";
import { prepareDeployNames, type PrivateKind } from "@/lib/deploy/private-names";
import { callsOf, canCarry, pathService, type PathService, type ServiceCall } from "./find";

const TARGET = {
    select: {
        id: true,
        name: true,
        kind: true,
        hostId: true,
        runtime: true,
        proxyNetwork: true,
        host: { select: { address: true } }
    }
} as const;
const ROW = { fromTarget: TARGET, atTarget: TARGET } as const;
type Row = Prisma.PrivatePathGetPayload<{ include: typeof ROW }>;
type Target = Row["fromTarget"];

/** How long two ends that just started may take to find each other. */
const MEET_MS = 30_000;
const LOOK_EVERY_MS = 2_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A path that could not be made. The message is for the log; the server is the one
 *  whose port did not answer, or that could not be reached. */
export class PathFailed extends Error {
    public constructor(
        public readonly server: string,
        message: string
    ) {
        super(message);
        this.name = "PathFailed";
    }
}

export interface PathWanted {
    readonly service: { readonly kind: PrivateKind; readonly id: string };
    readonly ownerId: string;
    readonly fromTargetId: string;
    readonly atTargetId: string;
    readonly ports: readonly number[];
    /** False makes the path and proves it, without the names answering yet. */
    readonly answering: boolean;
    /** The calling server's edge uses it too, and it holds what arrives early. */
    readonly fronting?: boolean;
}

// ---------------------------------------------------------------------------
// One path
// ---------------------------------------------------------------------------

/** One piece of work on a path at a time: a move, a deploy and the pass can all want it. */
const working = new Map<string, Promise<unknown>>();

async function alone<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = working.get(key);
    const mine = (before ?? Promise.resolve()).catch(() => undefined).then(work);
    working.set(key, mine);
    try {
        return await mine;
    } finally {
        if (working.get(key) === mine) working.delete(key);
    }
}

const keyOf = (one: { fromTargetId: string; atTargetId: string }, serviceId: string) =>
    `${serviceId}:${one.fromTargetId}:${one.atTargetId}`;

async function portOn(targetId: string): Promise<number> {
    const rows = await prisma.privatePath.findMany({
        where: { listenTargetId: targetId },
        select: { listenPort: true }
    });
    const port = plan.freePathPort(rows.map((row) => row.listenPort));
    if (port === null) throw new Error("Every port for private paths on this server is taken");
    return port;
}

/** Write something that holds a port; another path may take the same one first. */
async function withPort<T>(targetId: string, write: (port: number) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
        try {
            return await write(await portOn(targetId));
        } catch (error) {
            if ((error as { code?: string }).code !== "P2002" || attempt >= 3) throw error;
        }
    }
}

async function rowFor(want: PathWanted): Promise<Row> {
    const where = {
        serviceId_fromTargetId_atTargetId: {
            serviceId: want.service.id,
            fromTargetId: want.fromTargetId,
            atTargetId: want.atTargetId
        }
    };
    const found = await prisma.privatePath.findUnique({ where, include: ROW });
    if (found) return found;
    const [from, at] = await Promise.all(
        [want.fromTargetId, want.atTargetId].map((id) =>
            prisma.deployTarget.findUniqueOrThrow({ where: { id }, ...TARGET })
        )
    );
    const listener = plan.listeners(from!, at!)[0];
    if (!listener) throw new PathFailed("", "Neither server can be dialed");
    const atPair = wg.generateKeyPair();
    const fromPair = wg.generateKeyPair();
    return withPort(listener.id, (listenPort) =>
        prisma.privatePath.create({
            data: {
                ownerId: want.ownerId,
                serviceKind: want.service.kind,
                serviceId: want.service.id,
                fromTargetId: want.fromTargetId,
                atTargetId: want.atTargetId,
                listenTargetId: listener.id,
                listenPort,
                atPublicKey: atPair.publicKey,
                atKeySealed: tunnels.sealKey(atPair.privateKey),
                fromPublicKey: fromPair.publicKey,
                fromKeySealed: tunnels.sealKey(fromPair.privateKey)
            },
            include: ROW
        })
    );
}

/** The network a service is dialed on by its container's own name. */
function baseNetwork(service: PathService, target: Target): string {
    return networksForService({
        environment: service.environment,
        serviceId: service.id,
        target,
        published: false,
        routed: false
    })[0]!;
}

/** The ports a path carries. An application called without one is reached on its own. */
function carriedPorts(service: PathService, ports: readonly number[]): plan.CarriedPort[] {
    const portless = service.kind === "application" && !ports.includes(80);
    return [
        ...(portless ? [{ port: 80, to: service.port }] : []),
        ...ports.map((port) => ({ port, to: port }))
    ];
}

/** What both ends run, as the service is now. */
async function endsOf(row: Row, service: PathService, ports: number[], fronting: boolean) {
    const listener = row.listenTargetId === row.atTargetId ? row.atTarget : row.fromTarget;
    const address = listener.host?.address ?? "";
    const config = plan.pathConfigs({
        keys: {
            atPrivateKey: tunnels.openKey(row.atKeySealed),
            atPublicKey: row.atPublicKey,
            fromPrivateKey: tunnels.openKey(row.fromKeySealed),
            fromPublicKey: row.fromPublicKey
        },
        listen: listener === row.atTarget ? "at" : "from",
        listenPort: row.listenPort,
        endpoint: `${isIP(address) === 6 ? `[${address}]` : address}:${row.listenPort}`,
        carried: carriedPorts(service, ports),
        origin: service.container,
        hold: fronting
    });
    const common = { tunnelId: row.id, statusPort: plan.statusPortFor([...ports, 80]) };
    const end = (side: "at" | "from"): Pick<wg.EndSpecInput, "end" | "listenPort" | "config"> => ({
        end: listener === (side === "at" ? row.atTarget : row.fromTarget) ? "public" : "nat",
        config: config[side],
        ...(listener === (side === "at" ? row.atTarget : row.fromTarget)
            ? { listenPort: row.listenPort }
            : {})
    });
    const at: wg.EndSpecInput = {
        ...common,
        ...end("at"),
        networks: [
            ...new Set([
                baseNetwork(service, row.atTarget),
                ...(fronting ? [row.atTarget.proxyNetwork] : [])
            ])
        ]
    };
    const from: wg.EndSpecInput = {
        ...common,
        ...end("from"),
        networks: [baseNetwork(service, row.fromTarget)]
    };
    return { at, from, listener };
}

/** What answers to the service's names on the calling server. */
async function namesOf(
    row: Row,
    service: PathService,
    ports: number[],
    ends: Ends
): Promise<ComposeSpecService> {
    const { networkAliases } = await prepareDeployNames({
        kind: service.kind,
        id: service.id,
        slug: service.slug,
        privateNetwork: service.privateNetwork,
        environment: service.environment,
        projectSlug: service.environment.project.slug,
        target: row.atTarget
    });
    return plan.namesService({
        helper: wg.endNames(row.id, ends.at.end).helper,
        container: service.container,
        ports: carriedPorts(service, ports).map((one) => one.port),
        network: ends.at.networks[0]!,
        networkAliases
    });
}

type Ends = Awaited<ReturnType<typeof endsOf>>;

/** Whether both ends have heard from each other lately. */
async function meets(row: Row, statusPort: number): Promise<boolean> {
    const into: Record<string, tunnels.TunnelStatus> = {};
    const helper = (side: "at" | "from") =>
        wg.endNames(
            row.id,
            row.listenTargetId === (side === "at" ? row.atTargetId : row.fromTargetId)
                ? "public"
                : "nat"
        ).helper;
    await tunnels.readEnds(
        row.ownerId,
        [
            { id: "at", target: row.atTarget, helper: helper("at"), peer: row.fromPublicKey, statusPort },
            { id: "from", target: row.fromTarget, helper: helper("from"), peer: row.atPublicKey, statusPort }
        ],
        Date.now(),
        into
    );
    return into.at?.health === "up" && into.from?.health === "up";
}

async function start(row: Row, target: Target, spec: ComposeSpec): Promise<void> {
    try {
        // An environment that shares the edge's network needs that network there.
        if (target.kind !== "local" && target.hostId && spec.networks.includes(target.proxyNetwork))
            await tunnels.ensureEdge(target.hostId, row.ownerId, target.proxyNetwork);
        await tunnels.upSpec(target, row.ownerId, spec);
    } catch (error) {
        throw new PathFailed(target.name, error instanceof Error ? error.message : String(error));
    }
}

/** The one that listens first: the other's first call is then heard at once. */
async function startEnds(row: Row, ends: Ends, names: ComposeSpecService | null): Promise<void> {
    const at = () => start(row, row.atTarget, frontSpec(ends, names));
    const from = () => start(row, row.fromTarget, wg.endSpec(ends.from));
    for (const one of ends.at.end === "public" ? [at, from] : [from, at]) await one();
}

/** The calling server's end, with what answers to the names once there is one. */
function frontSpec(ends: Ends, names: ComposeSpecService | null): ComposeSpec {
    const spec = wg.endSpec(ends.at);
    if (!names) return spec;
    return {
        ...spec,
        services: [...spec.services, names],
        networks: [...new Set([...(spec.networks ?? []), ...names.networks])]
    };
}

async function untilTheyMeet(row: Row, statusPort: number): Promise<boolean> {
    for (const until = Date.now() + MEET_MS; Date.now() < until; await sleep(LOOK_EVERY_MS))
        if (await meets(row, statusPort)) return true;
    return false;
}

/** Take both ends down. False while a server that has one cannot be reached. */
async function stopEnds(row: Row): Promise<boolean> {
    const listenerIsAt = row.listenTargetId === row.atTargetId;
    const stopped = await Promise.all(
        [
            { target: row.atTarget, end: listenerIsAt ? "public" : "nat" } as const,
            { target: row.fromTarget, end: listenerIsAt ? "nat" : "public" } as const
        ].map(async ({ target, end }) => {
            const ports = await getPorts(target, row.ownerId).catch(() => null);
            if (!ports) return false;
            try {
                await ports.composeDown(wg.endNames(row.id, end).project);
                return true;
            } catch {
                return await tunnels.endGone(ports, row.id, end);
            } finally {
                await ports.dispose().catch(() => undefined);
            }
        })
    );
    return stopped.every(Boolean);
}

/**
 * Make sure a path exists, carries these ports and answers. Costs one look when it
 * already does. Throws `PathFailed` when the two servers cannot find each other.
 */
export async function ensurePath(want: PathWanted): Promise<void> {
    await alone(keyOf(want, want.service.id), async () => {
        const service = await pathService(want.service.kind, want.service.id);
        if (!service) return;
        let row = await rowFor(want);
        // Never fewer ports or no names again: taking either away restarts the ends
        // under whoever is connected.
        const ports = plan.cleanPorts([...plan.readPorts(row.ports), ...want.ports]);
        const answering = want.answering || row.answering;
        const fronting = want.fronting === true || row.fronting;
        const untried = plan
            .listeners(row.fromTarget, row.atTarget)
            .filter((target) => target.id !== row.listenTargetId);
        for (;;) {
            const ends = await endsOf(row, service, ports, fronting);
            const names = answering ? await namesOf(row, service, ports, ends) : null;
            const statusPort = ends.at.statusPort!;
            const now = appliedOf(ends, names);
            const before = readApplied(row.applied);
            let up = before.ends === now.ends && (await meets(row, statusPort));
            try {
                if (!up) {
                    // The names stay on what already answers to them, and wait for the
                    // tunnel where nothing does yet.
                    await startEnds(row, ends, row.answering ? names : null);
                    row = await applied(row, { ...now, names: row.answering ? now.names : "" });
                    up = await untilTheyMeet(row, statusPort);
                }
                if (up && names && readApplied(row.applied).names !== now.names) {
                    await start(row, row.atTarget, frontSpec(ends, names));
                    row = await applied(row, now);
                }
            } catch (error) {
                await keep(row, { state: "down", error: serverOf(error) });
                throw error;
            }
            if (up) {
                await keep(row, {
                    state: "up",
                    error: null,
                    ports: JSON.stringify(ports),
                    answering,
                    fronting
                });
                return;
            }
            const next = untried.shift();
            if (!next) {
                await keep(row, { state: "down", error: ends.listener.name });
                throw new PathFailed(
                    ends.listener.name,
                    `UDP port ${row.listenPort} of ${ends.listener.name} did not answer`
                );
            }
            // Its port may be closed from outside while the other server's is not.
            await stopEnds(row);
            row = await withPort(next.id, (listenPort) =>
                prisma.privatePath.update({
                    where: { id: row.id },
                    data: { listenTargetId: next.id, listenPort, applied: null },
                    include: ROW
                })
            );
        }
    });
}

interface Applied {
    readonly ends: string;
    readonly names: string;
}

/** What is running, to compare with. The keys are left out: they are stored sealed. */
function appliedOf(ends: Ends, names: ComposeSpecService | null): Applied {
    const plain = [ends.at, ends.from].map(({ config, ...rest }) => ({
        ...rest,
        config: config.replace(/^PrivateKey = .*$/m, "")
    }));
    return { ends: JSON.stringify(plain), names: names ? JSON.stringify(names) : "" };
}

function readApplied(raw: string | null): Applied {
    return raw ? (JSON.parse(raw) as Applied) : { ends: "", names: "" };
}

async function applied(row: Row, now: Applied): Promise<Row> {
    return prisma.privatePath.update({
        where: { id: row.id },
        data: { applied: JSON.stringify(now) },
        include: ROW
    });
}

const serverOf = (error: unknown) => (error instanceof PathFailed ? error.server : null);

async function keep(row: Row, data: Prisma.PrivatePathUpdateManyMutationInput): Promise<void> {
    await prisma.privatePath.updateMany({
        where: { id: row.id },
        data: { ...data, checkedAt: new Date() }
    });
}

async function removePath(row: Row): Promise<void> {
    await alone(keyOf(row, row.serviceId), async () => {
        // The row stays while a server is away: it is what remembers the end left there.
        if (await stopEnds(row)) await prisma.privatePath.deleteMany({ where: { id: row.id } });
    });
}

// ---------------------------------------------------------------------------
// For a service that starts or moves
// ---------------------------------------------------------------------------

const wanted = (
    call: ServiceCall,
    fromTargetId: string,
    atTargetId: string,
    answering: boolean
): PathWanted => ({
    service: call.called,
    ownerId: call.called.environment.project.ownerId,
    fromTargetId,
    atTargetId,
    ports: call.ports,
    answering
});

/** The same path asked for by several callers, once and with every port. */
export function merged(wants: readonly PathWanted[]): PathWanted[] {
    const found = new Map<string, PathWanted>();
    for (const want of wants) {
        const key = keyOf(want, want.service.id);
        const known = found.get(key);
        found.set(key, {
            ...want,
            ports: plan.cleanPorts([...(known?.ports ?? []), ...want.ports]),
            answering: want.answering || known?.answering === true,
            fronting: want.fronting === true || known?.fronting === true
        });
    }
    return [...found.values()];
}

interface Place {
    readonly id: string;
    readonly environmentId: string;
}

/** What a service calls from the server it is about to start on. */
function reachedFrom(app: Place, calls: readonly ServiceCall[], targetId: string): PathWanted[] {
    return calls
        .filter((call) => call.caller.id === app.id && call.called.targetId !== targetId)
        .filter(canCarry)
        .map((call) => wanted(call, call.called.targetId, targetId, true));
}

/** Who calls a service that runs, or will run, on this server. */
function reachedBy(
    app: Place,
    calls: readonly ServiceCall[],
    targetId: string,
    answering: boolean
): PathWanted[] {
    return calls
        .filter((call) => call.called.id === app.id && call.caller.targetId !== targetId)
        .filter(canCarry)
        .map((call) => wanted(call, targetId, call.caller.targetId, answering));
}

/**
 * Everything a service needs to work from another server, before anything moves: what
 * it calls answers there, and the way back to it from its callers is proven. Throws
 * when one cannot be made, with the service untouched.
 */
export async function openForMove(app: Place, toTargetId: string): Promise<void> {
    const calls = await callsOf(app.environmentId, app.id);
    const wants = merged([
        ...reachedFrom(app, calls, toTargetId),
        ...reachedBy(app, calls, toTargetId, false)
    ]);
    for (const want of wants) await ensurePath(want);
}

// ---------------------------------------------------------------------------
// Visitors while a service with files changes server
// ---------------------------------------------------------------------------

/**
 * Make the way by which the old server's edge hands visitors to the new one, before
 * anything stops: whoever arrives while the last files are copied waits at the new
 * server until the service answers there. `edges` are the servers whose edge serves
 * its addresses. Nothing uses it yet.
 */
export async function openFront(input: {
    readonly service: PathWanted["service"];
    readonly ownerId: string;
    readonly toTargetId: string;
    readonly edges: readonly string[];
    readonly ports: readonly number[];
}): Promise<void> {
    for (const atTargetId of new Set(input.edges))
        await ensurePath({
            service: input.service,
            ownerId: input.ownerId,
            fromTargetId: input.toTargetId,
            atTargetId,
            ports: input.ports,
            answering: false,
            fronting: true
        });
}

/** A way from one server to a service on another, for Polaris's own use: what to dial
 *  there, and the network it is dialed on. */
export async function openWay(input: {
    readonly service: PathWanted["service"];
    readonly ownerId: string;
    readonly fromTargetId: string;
    readonly atTargetId: string;
    readonly port: number;
}): Promise<{ host: string; network: string }> {
    const { port, ...want } = input;
    await ensurePath({ ...want, ports: [port], answering: false });
    const [row, service] = await Promise.all([
        rowFor({ ...want, ports: [port], answering: false }),
        pathService(input.service.kind, input.service.id)
    ]);
    if (!service) throw new PathFailed("", "The service is gone");
    const end = row.listenTargetId === row.atTargetId ? "public" : "nat";
    return {
        host: wg.endNames(row.id, end).helper,
        network: baseNetwork(service, row.atTarget)
    };
}

const fronts = (serviceId: string, toTargetId: string) =>
    prisma.privatePath.findMany({
        where: { serviceId, fromTargetId: toTargetId, fronting: true },
        include: ROW
    });

/** Those who call it by name on the server it leaves are held too, from here on. */
export async function answerThroughFront(
    service: PathWanted["service"],
    fromTargetId: string,
    toTargetId: string
): Promise<void> {
    for (const row of await fronts(service.id, toTargetId))
        await ensurePath({
            service,
            ownerId: row.ownerId,
            fromTargetId: toTargetId,
            atTargetId: row.atTargetId,
            ports: [],
            answering: row.atTargetId === fromTargetId,
            fronting: true
        });
}

/** The service stays where it was: nobody is led to the other server any more. */
export async function closeFront(serviceId: string, toTargetId: string): Promise<void> {
    for (const row of await fronts(serviceId, toTargetId)) await removePath(row);
}

export interface Front {
    readonly applicationId: string;
    /** The machine whose edge hands visitors over: "local", or a server's id. */
    readonly edge: string;
    /** The machine the service is leaving, the same way. */
    readonly leaving: string;
    /** What that edge dials. */
    readonly host: string;
}

export const machineKey = (target: { readonly kind: string; readonly hostId: string | null }) =>
    target.kind === "local" ? "local" : (target.hostId ?? "");

/** Every service whose visitors are being handed over right now. */
export async function openFronts(): Promise<Front[]> {
    const moves = await prisma.serverMove.findMany({
        where: { front: "on", openKey: { not: null } },
        select: { applicationId: true, fromTargetId: true, toTargetId: true }
    });
    if (moves.length === 0) return [];
    const [rows, targets] = await Promise.all([
        prisma.privatePath.findMany({
            where: { fronting: true, serviceId: { in: moves.map((move) => move.applicationId) } },
            include: ROW
        }),
        prisma.deployTarget.findMany({
            where: { id: { in: moves.map((move) => move.fromTargetId) } },
            select: { id: true, kind: true, hostId: true }
        })
    ]);
    return rows.flatMap((row) => {
        const move = moves.find(
            (one) => one.applicationId === row.serviceId && one.toTargetId === row.fromTargetId
        );
        const leaving = targets.find((target) => target.id === move?.fromTargetId);
        if (!leaving) return [];
        const end = row.listenTargetId === row.atTargetId ? "public" : "nat";
        return [
            {
                applicationId: row.serviceId,
                edge: machineKey(row.atTarget),
                leaving: machineKey(leaving),
                host: wg.endNames(row.id, end).helper
            }
        ];
    });
}

/**
 * The service runs on its new server: its callers reach it there from here on. The old
 * copy goes on answering beside it until it is taken down, so a name always has
 * somebody behind it.
 */
export async function answerAfterMove(app: Place, targetId: string): Promise<void> {
    const calls = await callsOf(app.environmentId, app.id);
    // Every one is tried: a server that is away must not keep the rest waiting.
    const failed = new Map<string, unknown>();
    for (const want of merged(reachedBy(app, calls, targetId, true)))
        await ensurePath(want).catch((error: unknown) => failed.set(want.atTargetId, error));
    // The ways to where it was: left up, half of every lookup would lead nowhere.
    const old = await prisma.privatePath.findMany({
        where: {
            serviceId: app.id,
            OR: [{ atTargetId: targetId }, { fromTargetId: { not: targetId } }]
        },
        include: ROW
    });
    // One with no new way yet keeps the old one, which the old copy still answers.
    for (const row of old) if (!failed.has(row.atTargetId)) await removePath(row);
    for (const error of failed.values()) throw error;
}

/** Before a server goes from Polaris: what runs for its paths on either side is taken
 *  down. Its own side may be off already, and goes with it. */
export async function retirePaths(hostId: string): Promise<void> {
    const rows = await prisma.privatePath.findMany({
        where: { OR: [{ fromTarget: { hostId } }, { atTarget: { hostId } }] },
        include: ROW
    });
    for (const row of rows) {
        await alone(keyOf(row, row.serviceId), async () => {
            await stopEnds(row);
            await prisma.privatePath.deleteMany({ where: { id: row.id } });
        });
    }
}

/** How long a path that did not come up is left to the pass, so a deploy does not wait
 *  for the same silence every time. */
const LEFT_TO_THE_PASS_MS = 10 * 60_000;

/** Before a service starts on a server: what it calls on others answers there. What
 *  cannot be reached is said and does not stop the deploy; the pass goes on trying. */
export async function openBeforeStart(
    applicationId: string,
    targetId: string,
    say: (line: string) => void
): Promise<void> {
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        select: { id: true, environmentId: true }
    });
    if (!app) return;
    const wants = merged(
        reachedFrom(app, await callsOf(app.environmentId, app.id), targetId)
    );
    const down = await prisma.privatePath.findMany({
        where: {
            state: "down",
            atTargetId: targetId,
            serviceId: { in: wants.map((want) => want.service.id) },
            checkedAt: { gt: new Date(Date.now() - LEFT_TO_THE_PASS_MS) }
        },
        select: { serviceId: true, fromTargetId: true, atTargetId: true, error: true }
    });
    for (const want of wants) {
        try {
            const known = down.find((row) => keyOf(row, row.serviceId) === keyOf(want, want.service.id));
            if (known) throw new PathFailed(known.error ?? "", "It was down a moment ago");
            await ensurePath(want);
        } catch (error) {
            const server = serverOf(error);
            console.warn("polaris: a private path could not be made before a deploy:", error);
            say(
                server
                    ? `==> A service it uses is on another server and ${server} did not answer; UDP ports ${PATH_PORTS} have to be open there\n`
                    : "==> A service it uses is on another server and could not be reached yet\n"
            );
        }
    }
}

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

/** The environments with a call that could cross: spread over servers, linked to
 *  another project, or with a service that would start elsewhere. */
async function spreadEnvironments(): Promise<string[]> {
    const by = ["environmentId", "targetId"] as const;
    const [apps, databases, links, standbys, others] = await Promise.all([
        prisma.application.groupBy({ by: [...by], where: { binnedAt: null } }),
        prisma.managedDatabase.groupBy({ by: [...by], where: { binnedAt: null } }),
        prisma.privateLink.findMany({ select: { sourceId: true } }),
        prisma.serverStandby.findMany({ select: { applicationId: true } }),
        prisma.serviceServer.groupBy({ by: ["applicationId"] })
    ]);
    const servers = new Map<string, Set<string>>();
    for (const { environmentId, targetId } of [...apps, ...databases])
        servers.set(environmentId, (servers.get(environmentId) ?? new Set()).add(targetId));
    const spread = new Set([...servers].filter(([, on]) => on.size > 1).map(([id]) => id));
    const named = [
        ...links.map((link) => link.sourceId),
        ...standbys.map((standby) => standby.applicationId),
        ...others.map((other) => other.applicationId)
    ];
    if (named.length > 0) {
        const rows = await prisma.application.findMany({
            where: { id: { in: named }, binnedAt: null },
            select: { environmentId: true }
        });
        for (const row of rows) spread.add(row.environmentId);
    }
    return [...spread];
}

/** Every path something needs right now. */
export async function pathsNeeded(): Promise<PathWanted[]> {
    const select = { applicationId: true, targetId: true } as const;
    const elsewhere = (
        await Promise.all([
            prisma.serverStandby.findMany({ select }),
            prisma.serviceServer.findMany({ select })
        ])
    ).flat();
    const wants: PathWanted[] = [];
    for (const environmentId of await spreadEnvironments()) {
        for (const call of (await callsOf(environmentId)).filter(canCarry)) {
            const { caller, called } = call;
            // Also where the caller would start by itself, and where it runs besides.
            const besides = elsewhere
                .filter((one) => one.applicationId === caller.id)
                .map((one) => one.targetId);
            for (const at of new Set([caller.targetId, ...besides]))
                if (at !== called.targetId) wants.push(wanted(call, called.targetId, at, true));
        }
    }
    return merged(wants);
}

/** Paths brought up side by side: one to a silent server holds its place for a while. */
const SIDE_BY_SIDE = 4;

/** Keep every path that is needed up, and take away what nothing has needed for a while. */
export async function sweepPrivatePaths(now = Date.now()): Promise<{ kept: number; removed: number }> {
    const wants = await pathsNeeded();
    const needed = new Set(wants.map((want) => keyOf(want, want.service.id)));
    const queue = [...wants];
    await Promise.all(
        Array.from({ length: SIDE_BY_SIDE }, async () => {
            for (let want = queue.shift(); want; want = queue.shift())
                await ensurePath(want).catch((error: unknown) =>
                    console.warn("polaris: a private path is not up:", error)
                );
        })
    );

    const [rows, moves] = await Promise.all([
        prisma.privatePath.findMany({ include: ROW }),
        prisma.serverMove.findMany({
            where: { openKey: { not: null } },
            select: { fromTargetId: true, toTargetId: true, applicationId: true }
        })
    ]);
    let removed = 0;
    for (const row of rows) {
        const inUse =
            needed.has(keyOf(row, row.serviceId)) ||
            // Opened ahead of a service that is on its way.
            moves.some(
                (move) =>
                    move.applicationId === row.serviceId ||
                    [row.fromTargetId, row.atTargetId].includes(move.toTargetId)
            );
        if (inUse) {
            if (row.unusedSince) await keep(row, { unusedSince: null });
        } else if (!row.unusedSince) {
            await keep(row, { unusedSince: new Date(now) });
        } else if (now - row.unusedSince.getTime() >= plan.UNUSED_FOR_MS) {
            await removePath(row);
            removed += 1;
        }
    }
    return { kept: rows.length - removed, removed };
}

/** The servers a service's name answers on besides its own, with how each stands. */
export async function pathsTo(
    serviceId: string
): Promise<{ targetId: string; state: plan.PathState; server: string | null }[]> {
    const rows = await prisma.privatePath.findMany({
        where: { serviceId, answering: true },
        select: { atTargetId: true, state: true, error: true }
    });
    return rows.map((row) => ({
        targetId: row.atTargetId,
        state: plan.readPathState(row.state),
        server: row.error
    }));
}
