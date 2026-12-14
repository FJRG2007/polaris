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
    if (moved.count === 0) return false;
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
    for (const route of order) {
        const server = route.relayServer;
        if (!server || route.id === options.exclude) continue;
        const started = Date.now();
        const endpoint =
            route.id === active
                ? await relayEndpoint(server).catch(() => null)
                : // Not kept warm while it is only being tried: a second held
                  // connection to a camera that allows one. Once it carries the
                  // camera the warm pass keeps it, as for any other.
                  await publishOn(camera, route.id, false).catch(() => null);
        const value = endpoint ? await use(endpoint, route.id).catch(() => null) : null;
        if (value === null) {
            reportOutcome(camera.id, route.id, { ok: false, latencyMs: null });
            continue;
        }
        reportOutcome(camera.id, route.id, { ok: true, latencyMs: Date.now() - started });
        if (route.id !== active)
            await switchRoute(camera, route.id, "failed", { alreadyPublished: true });
        return { value, route: route.id };
    }
    return null;
}

async function knockAll(
    camera: RoutedCamera,
    routes: readonly plan.CameraRoute[]
): Promise<Map<plan.RouteId, Knock>> {
    const servers = await relayServers();
    const port = knockPort(camera);
    const knocks = new Map<plan.RouteId, Knock>();
    await Promise.all(
        routes.map(async (route) => {
            if (!route.relayServer) return;
            if (route.relayServer === "local") {
                knocks.set(route.id, await knockLocal(camera.address, port));
                return;
            }
            const server = servers.find((one) => one.serverId === route.relayServer);
            const answer = server
                ? await knockFromServer(server.serverId, server.ownerId, [
                      { key: "0", address: camera.address, port }
                  ]).catch(() => new Map<string, Knock>())
                : new Map<string, Knock>();
            knocks.set(route.id, answer.get("0") ?? { ok: false, latencyMs: null });
        })
    );
    return knocks;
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
        const routes = (await routesFor(camera)).filter((route) => route.relayServer);
        if (routes.length < 2 && !viewing) return;
        const active = activeOf(camera).id;
        const [knocks, bitrate] = await Promise.all([
            knockAll(camera, routes),
            viewing ? activeBitrate(camera, entry, active) : Promise.resolve(null)
        ]);
        for (const [route, knock] of knocks) {
            reportOutcome(camera.id, route, {
                ok: knock.ok,
                latencyMs: knock.latencyMs,
                ...(route === active && bitrate !== null ? { bitrateKbps: bitrate } : {})
            });
        }
        if (routes.length > 1) await decide(camera);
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
            where: { reachVia: { startsWith: "server:" } }
        });
        if (remote === 0) return { probed: 0 };
    }
    const cameras = await prisma.camera.findMany({
        where: { enabled: true, privacy: false },
        select: ROUTED_CAMERA_SELECT,
        take: MOST_CAMERAS
    });
    let probed = 0;
    for (const camera of cameras) {
        if (!probesInBackground(camera)) continue;
        const entry = measuredOf(camera.id);
        if (Date.now() - entry.probedAt < BACKGROUND_PROBE_MS) continue;
        await probeIfDue(camera, false);
        probed += 1;
    }
    return { probed };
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
