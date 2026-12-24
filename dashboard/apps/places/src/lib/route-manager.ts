/**
 * The one place that decides which route carries each camera.
 *
 * Every integration reaches a camera through a relay, and asks which relay with
 * `relayServerFor(reachVia, activeRoute)`. This module is what moves
 * `activeRoute`: it measures the routes, walks them in order when the active one
 * fails mid-request, and switches back when a better one has been steady for a
 * while. The wall, the viewer, recording, detection, talk and the sweeps all read
 * the same column, so they all fail over together - none of them carries a copy
 * of this logic.
 *
 * The choice is stored on the camera row so every process agrees on it. The
 * measurements are not: they are this process's own recent view, cheap to lose,
 * and rebuilt by the next probe.
 *
 * What it costs: nothing for a camera with one route, which is every camera in a
 * house with no remote server. A camera with several is probed while somebody is
 * watching it, at most every `VIEWING_PROBE_MS`, and otherwise every
 * `BACKGROUND_PROBE_MS`, with a TCP knock per route - never by opening a stream.
 * Battery cameras are only probed while watched, since a knock can wake them.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { cameraVendor } from "./vendors";
import { cameraTarget } from "./cameras";
import { MATTER_VENDOR } from "./matter-code";
import { drawsFromBattery } from "./camera-models";
import { knockFromServer, knockLocal, type Knock } from "./route-probe";
import {
    keepsWarm,
    publishCamera,
    relayEndpoint,
    relayTraffic,
    streamName,
    unpublishCamera,
    type RelayEndpoint
} from "./relay";
import * as plan from "./camera-routes";

/** The relay app every route runs through. */
const RELAY_APP = "camera-hub";

/** A probe round while somebody watches the camera. */
export const VIEWING_PROBE_MS = 15_000;
/** A probe round for a camera with more than one route that nobody watches. */
export const BACKGROUND_PROBE_MS = 10 * 60_000;
/** How long the list of machines running a relay is trusted. */
const SERVERS_TTL_MS = 60_000;
/** Bounded, so a deployment with many cameras cannot grow this without end. */
const MOST_CAMERAS = 5_000;
/** How long a route that just failed is skipped by a request that only tries it. */
export const RETRY_AFTER_MS = VIEWING_PROBE_MS;
/** Targets in one server command, so the command line stays well under a shell's limit. */
const KNOCKS_PER_EXEC = 200;
/** Sockets this machine opens at once in one probe round. */
const LOCAL_KNOCKS_AT_ONCE = 100;

/** A camera as the route manager needs it. */
export interface RoutedCamera {
    readonly id: string;
    readonly installedAppId: string;
    readonly vendor: string;
    readonly reachVia: string;
    readonly activeRoute: string | null;
    readonly routeChangedAt: Date | string | null;
    readonly enabled: boolean;
    readonly privacy: boolean;
    readonly power: string;
    readonly address: string;
    readonly rtspPort: number;
}

/** The columns `RoutedCamera` is read from, for a `select`. */
export const ROUTED_CAMERA_SELECT = {
    id: true,
    installedAppId: true,
    vendor: true,
    reachVia: true,
    activeRoute: true,
    routeChangedAt: true,
    enabled: true,
    privacy: true,
    power: true,
    address: true,
    rtspPort: true
} as const;

interface Measured {
    health: Map<plan.RouteId, plan.RouteHealth>;
    probedAt: number;
    probing: Promise<void> | null;
    /** The relay's byte count for this camera on the active route, last read. */
    bytes: { route: plan.RouteId; at: number; value: number } | null;
}

const measured = new Map<string, Measured>();

function measuredOf(cameraId: string): Measured {
    let found = measured.get(cameraId);
    if (!found) {
        if (measured.size >= MOST_CAMERAS) measured.delete(measured.keys().next().value as string);
        found = { health: new Map(), probedAt: 0, probing: null, bytes: null };
        measured.set(cameraId, found);
    }
    return found;
}

/** Forget what this process measured, for tests and for a camera removed. */
export function forgetRoutes(cameraId?: string): void {
    if (cameraId) measured.delete(cameraId);
    else measured.clear();
    if (!cameraId) relayServersCache = null;
}

/** A machine running a camera relay, and who installed it there. */
interface RelayServer {
    readonly serverId: string;
    readonly ownerId: string;
}

let relayServersCache: { at: number; servers: Promise<RelayServer[]> } | null = null;

/**
 * Every machine that already runs a camera relay.
 *
 * These are the Polaris nodes a camera can be carried through: this machine,
 * any other Polaris server, and the server behind a VPN private network, which
 * runs on an enrolled server like any other. A server only becomes a candidate
 * once it has a relay, so discovering routes never deploys anything on its own.
 */
export function relayServers(): Promise<RelayServer[]> {
    const now = Date.now();
    if (relayServersCache && now - relayServersCache.at < SERVERS_TTL_MS)
        return relayServersCache.servers;
    const servers = (async () => {
        const installs = await prisma.installedApp.findMany({
            where: {
                catalogId: RELAY_APP,
                status: { not: "removed" },
                applicationId: { not: null }
            },
            select: { ownerId: true, targetId: true },
            take: 100
        });
        const targetIds = installs.flatMap((install) =>
            install.targetId ? [install.targetId] : []
        );
        const targets = targetIds.length
            ? await prisma.deployTarget.findMany({
                  where: { id: { in: targetIds } },
                  select: { id: true, kind: true, hostId: true }
              })
            : [];
        const byId = new Map(targets.map((target) => [target.id, target]));
        const found = new Map<string, RelayServer>();
        for (const install of installs) {
            const target = install.targetId ? byId.get(install.targetId) : undefined;
            const serverId = !target || target.kind === "local" ? "local" : target.hostId;
            if (serverId && !found.has(serverId))
                found.set(serverId, { serverId, ownerId: install.ownerId });
        }
        return [...found.values()];
    })().catch(() => [] as RelayServer[]);
    relayServersCache = { at: now, servers };
    return servers;
}

/** Every route this camera has. */
export async function routesFor(
    camera: Pick<RoutedCamera, "reachVia" | "vendor">
): Promise<plan.CameraRoute[]> {
    const servers = (await relayServers()).map((server) => server.serverId);
    return plan.candidateRoutes(camera, servers, { pinned: camera.vendor === MATTER_VENDOR });
}

/** The route carrying the camera now: the stored one, else its settings'. */
export function activeOf(
    camera: Pick<RoutedCamera, "activeRoute" | "routeChangedAt" | "reachVia">
): plan.ActiveRoute {
    if (camera.activeRoute && plan.relayServerOf(camera.activeRoute)) {
        const since = camera.routeChangedAt ? new Date(camera.routeChangedAt).getTime() : 0;
        return { id: camera.activeRoute, since: Number.isFinite(since) ? since : 0 };
    }
    return { id: plan.preferredRoute(camera.reachVia), since: 0 };
}

/** Record how a use of a route went. */
export function reportOutcome(
    cameraId: string,
    routeId: plan.RouteId,
    sample: Omit<plan.RouteSample, "at"> & { at?: number }
): void {
    const entry = measuredOf(cameraId);
    entry.health.set(
        routeId,
        plan.recordSample(entry.health.get(routeId), { at: Date.now(), ...sample })
    );
}

/** What this process has measured for a camera, by route. */
export function healthOf(cameraId: string): ReadonlyMap<plan.RouteId, plan.RouteHealth> {
    return measured.get(cameraId)?.health ?? new Map();
}

/** The port a knock goes to: the make's own protocol port, else RTSP. */
function knockPort(camera: Pick<RoutedCamera, "vendor" | "rtspPort">): number {
    return cameraVendor(camera.vendor).nativePort ?? camera.rtspPort;
}

/**
 * Move a camera onto another route: written down only if nobody else moved it
 * first, then handed to the new route's relay and taken off the old one, so the
 * camera keeps giving its one connection to exactly one relay.
 */
export async function switchRoute(
    camera: RoutedCamera,
    to: plan.RouteId,
    reason: string,
    options: { readonly alreadyPublished?: boolean } = {}
): Promise<boolean> {
    const from = activeOf(camera).id;
    if (from === to) return false;
    const moved = await prisma.camera.updateMany({
        where: { id: camera.id, activeRoute: camera.activeRoute },
        data: { activeRoute: to, routeChangedAt: new Date() }
    });
    if (moved.count === 0) {
        if (options.alreadyPublished) await releaseUnlessActive(camera.id, to);
        return false;
    }
    console.info(`[places] camera ${camera.id} route ${from} -> ${to} (${reason})`);
    await Promise.allSettled([
        options.alreadyPublished ? null : publishOn(camera, to),
        releaseFrom(camera.id, from, to)
    ]);
    return true;
}

async function publishOn(
    camera: RoutedCamera,
    route: plan.RouteId,
    warm = keepsWarm(camera)
): Promise<RelayEndpoint | null> {
    const server = plan.relayServerOf(route);
    if (!server) return null;
    const endpoint = await relayEndpoint(server);
    if (!endpoint) return null;
    const target = await cameraTarget(camera.installedAppId, camera.id);
    if (!target) return null;
    await publishCamera(endpoint, target, camera.vendor, { warm });
    return endpoint;
}

async function releaseFrom(cameraId: string, from: plan.RouteId, to: plan.RouteId): Promise<void> {
    const before = plan.relayServerOf(from);
    if (!before || before === plan.relayServerOf(to)) return;
    const endpoint = await relayEndpoint(before).catch(() => null);
    if (endpoint) await unpublishCamera(endpoint, cameraId);
}

/**
 * Take a camera off a route's relay unless the route the camera is on now runs
 * through that same relay: a route that was only tried must not keep a claim on
 * the camera's one connection.
 */
async function releaseUnlessActive(cameraId: string, route: plan.RouteId): Promise<void> {
    const server = plan.relayServerOf(route);
    if (!server) return;
    const now = await prisma.camera
        .findFirst({ where: { id: cameraId }, select: { activeRoute: true, reachVia: true } })
        .catch(() => null);
    if (!now) return;
    if (plan.relayServerOf(activeOf({ ...now, routeChangedAt: null }).id) === server) return;
    const endpoint = await relayEndpoint(server).catch(() => null);
    if (endpoint) await unpublishCamera(endpoint, cameraId).catch(() => undefined);
}

/** Whether a route failed so recently that a request should not try it again yet. */
function failedRecently(health: plan.RouteHealth | undefined, now: number): boolean {
    const last = health?.samples.at(-1);
    return !!last && !last.ok && now - last.at < RETRY_AFTER_MS;
}

/** Decide, and switch if the decision says so. */
export async function decide(camera: RoutedCamera, now = Date.now()): Promise<plan.RouteChoice> {
    const routes = await routesFor(camera);
    const choice = plan.selectRoute(routes, healthOf(camera.id), activeOf(camera), now);
    if (choice.switched && choice.id) {
        const moved = await switchRoute(camera, choice.id, choice.reason);
        return moved ? choice : { ...choice, switched: false };
    }
    return choice;
}

/**
 * Use a camera through the best route that works, right now.
 *
 * The active route first; when it fails, the rest best first, each one tried at
 * once rather than after a probe. The first that works becomes the active route.
 * A route that fails is recorded, so the next request skips it once it is down.
 * `use` answers null when the route's relay could not serve the camera.
 */
export async function onBestRoute<T>(
    camera: RoutedCamera,
    use: (endpoint: RelayEndpoint, route: plan.RouteId) => Promise<T | null>,
    options: { readonly exclude?: plan.RouteId } = {}
): Promise<{ value: T; route: plan.RouteId } | null> {
    const routes = await routesFor(camera);
    const active = activeOf(camera).id;
    const ranked = plan.rankedRoutes(routes, healthOf(camera.id));
    const activeRoute = routes.find((route) => route.id === active);
    // The active route goes first while it is usable, and last when it is
    // down: a request is not refused because this process saw it fail twice.
    const order = [
        ...ranked.filter((route) => route.id === active),
        ...ranked.filter((route) => route.id !== active),
        ...(activeRoute && !ranked.includes(activeRoute) ? [activeRoute] : [])
    ];
    if (!activeRoute && order.length === 0) {
        const fallback = routes.find((route) => route.preferred);
        if (fallback) order.push(fallback);
    }
    const health = healthOf(camera.id);
    for (const route of order) {
        const server = route.relayServer;
        if (!server || route.id === options.exclude) continue;
        const tried = route.id !== active;
        const started = Date.now();
        if (tried && failedRecently(health.get(route.id), started)) continue;
        const endpoint = tried
            ? // Not kept warm while it is only being tried: a second held
              // connection to a camera that allows one. Once it carries the
              // camera the warm pass keeps it, as for any other.
              await publishOn(camera, route.id, false).catch(() => null)
            : await relayEndpoint(server).catch(() => null);
        const value = endpoint ? await use(endpoint, route.id).catch(() => null) : null;
        if (value === null) {
            reportOutcome(camera.id, route.id, { ok: false, latencyMs: null });
            if (tried && endpoint) await releaseUnlessActive(camera.id, route.id);
            continue;
        }
        reportOutcome(camera.id, route.id, { ok: true, latencyMs: Date.now() - started });
        if (route.id !== active)
            await switchRoute(camera, route.id, "failed", { alreadyPublished: true });
        return { value, route: route.id };
    }
    return null;
}

/** One camera's routes, as a probe round knocks on them. */
interface ProbeJob {
    readonly camera: RoutedCamera;
    readonly routes: readonly plan.CameraRoute[];
}

interface KnockTarget {
    readonly cameraId: string;
    readonly route: plan.RouteId;
    readonly address: string;
    readonly port: number;
}

async function inChunks<T>(
    items: readonly T[],
    size: number,
    run: (chunk: readonly T[]) => Promise<void>
): Promise<void> {
    for (let index = 0; index < items.length; index += size)
        await run(items.slice(index, index + size));
}

/**
 * Knock on every route of every camera given: this machine's knocks a bounded
 * number at a time, and one command per server carrying every camera that
 * server is a route for, servers in parallel.
 */
async function knockAll(jobs: readonly ProbeJob[]): Promise<Map<string, Map<plan.RouteId, Knock>>> {
    const servers = new Map((await relayServers()).map((server) => [server.serverId, server]));
    const found = new Map<string, Map<plan.RouteId, Knock>>();
    const local: KnockTarget[] = [];
    const remote = new Map<string, KnockTarget[]>();
    for (const { camera, routes } of jobs) {
        const knocks = new Map<plan.RouteId, Knock>();
        found.set(camera.id, knocks);
        const port = knockPort(camera);
        for (const route of routes) {
            if (!route.relayServer) continue;
            knocks.set(route.id, { ok: false, latencyMs: null });
            const target = { cameraId: camera.id, route: route.id, address: camera.address, port };
            if (route.relayServer === "local") local.push(target);
            else if (servers.has(route.relayServer)) {
                const onServer = remote.get(route.relayServer) ?? [];
                onServer.push(target);
                remote.set(route.relayServer, onServer);
            }
        }
    }
    const record = (target: KnockTarget, knock: Knock) =>
        found.get(target.cameraId)?.set(target.route, knock);
    await Promise.all([
        inChunks(local, LOCAL_KNOCKS_AT_ONCE, async (chunk) => {
            await Promise.all(
                chunk.map(async (target) =>
                    record(target, await knockLocal(target.address, target.port))
                )
            );
        }),
        ...[...remote].map(([serverId, targets]) =>
            inChunks(targets, KNOCKS_PER_EXEC, async (chunk) => {
                const server = servers.get(serverId)!;
                const answer = await knockFromServer(
                    server.serverId,
                    server.ownerId,
                    chunk.map((target, index) => ({
                        key: String(index),
                        address: target.address,
                        port: target.port
                    }))
                ).catch(() => new Map<string, Knock>());
                chunk.forEach((target, index) => {
                    const knock = answer.get(String(index));
                    if (knock) record(target, knock);
                });
            })
        )
    ]);
    return found;
}

/** What the relay on the active route received for this camera since the last
 *  read, in kilobits a second. */
async function activeBitrate(
    camera: RoutedCamera,
    entry: Measured,
    active: plan.RouteId
): Promise<number | null> {
    const server = plan.relayServerOf(active);
    const endpoint = server ? await relayEndpoint(server).catch(() => null) : null;
    const traffic = endpoint ? await relayTraffic(endpoint) : null;
    if (!traffic) return null;
    const value =
        (traffic[streamName(camera.id, "main")] ?? 0) +
        (traffic[streamName(camera.id, "sub")] ?? 0);
    const now = Date.now();
    const before = entry.bytes;
    entry.bytes = { route: active, at: now, value };
    if (!before || before.route !== active || value < before.value || now <= before.at) return null;
    return Math.round(((value - before.value) * 8) / (now - before.at));
}

/** Whether the route a camera is on is no longer one of its routes - its relay is gone. */
function strandedOn(camera: RoutedCamera, routes: readonly plan.CameraRoute[]): boolean {
    const active = activeOf(camera).id;
    return !routes.some((route) => route.id === active);
}

/** The routes a probe round knocks on, or null when the camera needs none. */
async function probeJob(camera: RoutedCamera, viewing: boolean): Promise<ProbeJob | null> {
    const routes = (await routesFor(camera)).filter((route) => route.relayServer);
    if (routes.length < 2 && !viewing && !strandedOn(camera, routes)) return null;
    return { camera, routes };
}

/** Record what a probe round found for one camera, then decide. */
async function settle(
    job: ProbeJob,
    knocks: ReadonlyMap<plan.RouteId, Knock>,
    bitrate: number | null
): Promise<void> {
    const { camera, routes } = job;
    const active = activeOf(camera).id;
    for (const [route, knock] of knocks) {
        reportOutcome(camera.id, route, {
            ok: knock.ok,
            latencyMs: knock.latencyMs,
            ...(route === active && bitrate !== null ? { bitrateKbps: bitrate } : {})
        });
    }
    if (routes.length > 1 || strandedOn(camera, routes)) await decide(camera);
}

/**
 * Measure every route of a camera if it is due, then decide.
 *
 * Shared between concurrent callers, so two tabs watching one camera cause one
 * probe round, not two.
 */
export async function probeIfDue(camera: RoutedCamera, viewing: boolean): Promise<void> {
    const entry = measuredOf(camera.id);
    const due = viewing ? VIEWING_PROBE_MS : BACKGROUND_PROBE_MS;
    if (entry.probing) return entry.probing;
    if (Date.now() - entry.probedAt < due) return;
    entry.probing = (async () => {
        const job = await probeJob(camera, viewing);
        if (!job) return;
        const active = activeOf(camera).id;
        const [knocks, bitrate] = await Promise.all([
            knockAll([job]),
            viewing ? activeBitrate(camera, entry, active) : Promise.resolve(null)
        ]);
        await settle(job, knocks.get(camera.id) ?? new Map(), bitrate);
    })()
        .catch((error) => console.warn("[places] camera route probe failed", error))
        .finally(() => {
            entry.probedAt = Date.now();
            entry.probing = null;
        });
    return entry.probing;
}

/** Whether the background pass may knock on this camera at all. */
export function probesInBackground(
    camera: Pick<RoutedCamera, "enabled" | "privacy" | "power" | "vendor">
): boolean {
    return (
        camera.enabled &&
        !camera.privacy &&
        !drawsFromBattery(camera.power) &&
        camera.vendor !== MATTER_VENDOR
    );
}

/**
 * The low-cadence pass: cameras with more than one route, probed when due, so a
 * better route that returned is switched back to even with nobody watching.
 * A house where every camera has one route does nothing here at all.
 */
export async function sweepRoutes(): Promise<{ probed: number }> {
    const servers = await relayServers();
    // Only this machine runs a relay: every camera has the one route it has.
    if (servers.every((server) => server.serverId === "local")) {
        const remote = await prisma.camera.count({
            where: {
                OR: [
                    { reachVia: { startsWith: "server:" } },
                    { activeRoute: { startsWith: "server:" } }
                ]
            }
        });
        if (remote === 0) return { probed: 0 };
    }
    const cameras = await prisma.camera.findMany({
        where: { enabled: true, privacy: false },
        select: ROUTED_CAMERA_SELECT,
        take: MOST_CAMERAS
    });
    const jobs: ProbeJob[] = [];
    for (const camera of cameras) {
        if (!probesInBackground(camera)) continue;
        const entry = measuredOf(camera.id);
        if (entry.probing || Date.now() - entry.probedAt < BACKGROUND_PROBE_MS) continue;
        const job = await probeJob(camera, false);
        if (job) jobs.push(job);
        else entry.probedAt = Date.now();
    }
    if (jobs.length === 0) return { probed: 0 };
    const round = (async () => {
        const knocks = await knockAll(jobs);
        for (const job of jobs) {
            await settle(job, knocks.get(job.camera.id) ?? new Map(), null).catch((error) =>
                console.warn("[places] camera route probe failed", error)
            );
        }
    })().catch((error) => console.warn("[places] camera route pass failed", error));
    const entries = jobs.map((job) => measuredOf(job.camera.id));
    for (const entry of entries) entry.probing = round;
    try {
        await round;
    } finally {
        const now = Date.now();
        for (const entry of entries) {
            entry.probedAt = now;
            if (entry.probing === round) entry.probing = null;
        }
    }
    return { probed: jobs.length };
}

/** A camera's routes as the viewer and the settings show them. */
export async function routeStatus(camera: RoutedCamera): Promise<plan.RouteStatus> {
    const routes = await routesFor(camera);
    const health = healthOf(camera.id);
    const active = activeOf(camera).id;
    const hostIds = routes.flatMap((route) =>
        route.relayServer && route.relayServer !== "local" ? [route.relayServer] : []
    );
    const hosts = hostIds.length
        ? await prisma.host.findMany({
              where: { id: { in: hostIds } },
              select: { id: true, name: true }
          })
        : [];
    const names = new Map(hosts.map((one) => [one.id, one.name]));
    return {
        active,
        changedAt: camera.routeChangedAt ? new Date(camera.routeChangedAt).toISOString() : null,
        routes: routes.map((route) => ({
            id: route.id,
            kind: route.kind,
            name: route.kind === "server" ? (names.get(route.relayServer ?? "") ?? null) : null,
            state: plan.routeState(route, health.get(route.id), active),
            preferred: route.preferred,
            unavailable: route.unavailable,
            score: plan.scoreRoute(route, health.get(route.id)),
            quality: plan.routeQuality(health.get(route.id))
        }))
    };
}

/**
 * Take a camera off every relay, for a camera being removed: a failover may
 * have handed it to more than the one it is on now.
 */
export async function releaseEverywhere(cameraId: string): Promise<void> {
    const servers = await relayServers();
    await Promise.allSettled(
        servers.map(async (server) => {
            const endpoint = await relayEndpoint(server.serverId);
            if (endpoint) await unpublishCamera(endpoint, cameraId);
        })
    );
    forgetRoutes(cameraId);
}

/** A camera of this house as the route manager reads it, or null. */
export async function routedCamera(
    installedAppId: string,
    cameraId: string
): Promise<RoutedCamera | null> {
    return prisma.camera.findFirst({
        where: { id: cameraId, installedAppId },
        select: ROUTED_CAMERA_SELECT
    });
}
