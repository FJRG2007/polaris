/**
 * Every way Places can reach one camera, how well each is doing, and which one
 * carries the picture.
 *
 * A camera used to have exactly one way in: straight from this machine, or
 * through the relay on one named server. When this machine and the camera stop
 * sharing a network (a server moved, a router replaced, a camera on a guest
 * Wi-Fi) that single choice is simply wrong until somebody edits it, and the
 * wall goes dark in the meantime. So a camera now has a list of routes, each one
 * measured, and the best one is used - switching on its own when the active one
 * fails, and coming back when a better one returns.
 *
 * The same idea as go2rtc's and Frigate's "several sources for one camera", but
 * with an explicit order and health rather than codec matching: go2rtc combines
 * sources to cover codecs, it does not fail over between them, which is the
 * part this adds.
 *
 * Pure: the scoring, the choice and the hysteresis are asserted in tests, and
 * the screens import the types.
 */

/** direct | server:<hostId> | cloud:<vendor>. */
export type RouteId = string;

export type RouteKind = "direct" | "server" | "cloud";

/** Why a route is listed but cannot be used. */
export type RouteUnavailable = "noPermittedApi";

export interface CameraRoute {
    readonly id: RouteId;
    readonly kind: RouteKind;
    /** The relay machine this route runs through: "local" for direct, the
     *  server's id for a server, null for a cloud route. */
    readonly relayServer: string | null;
    /** Whether the camera's own settings name this route. Ties go to it. */
    readonly preferred: boolean;
    readonly unavailable: RouteUnavailable | null;
}

/** One measurement of one route. */
export interface RouteSample {
    readonly at: number;
    readonly ok: boolean;
    /** Time to open a connection to the camera from that route's machine. */
    readonly latencyMs: number | null;
    /** What the relay received for this camera since the last sample. */
    readonly bitrateKbps?: number | null;
    /** Share of frames the viewer dropped, 0..1, reported by the player. */
    readonly droppedRatio?: number | null;
    readonly width?: number | null;
    readonly height?: number | null;
}

export interface RouteHealth {
    /** Newest last, at most `MAX_SAMPLES`. */
    readonly samples: readonly RouteSample[];
    /** Failures in a row since the last success. */
    readonly failures: number;
}

/** The route in use and since when. */
export interface ActiveRoute {
    readonly id: RouteId;
    readonly since: number;
}

export type SwitchReason = "initial" | "failed" | "better" | "kept" | "none";

export interface RouteChoice {
    readonly id: RouteId | null;
    readonly switched: boolean;
    readonly reason: SwitchReason;
}

export const MAX_SAMPLES = 8;
/** A route that has failed this many times in a row is down until it answers. */
export const DOWN_AFTER = 2;
/** How much better another route has to score before the active one is left. */
export const HYSTERESIS = 15;
/** How long a route that was just switched to is kept, whatever the scores say,
 *  unless it fails outright: a picture that changes route every probe is worse
 *  than one that stays on the second best. */
export const MIN_DWELL_MS = 60_000;
/** Successes in a row another route needs before it may take over. */
export const STEADY_SAMPLES = 2;

export const DIRECT: RouteId = "direct";
const SERVER = "server:";
const CLOUD = "cloud:";

/** The relay machine a route runs through: "local" for direct, a server's id
 *  for a server route, null for anything else. */
export function relayServerOf(id: RouteId): string | null {
    if (id === DIRECT || id === "local") return "local";
    if (id.startsWith(SERVER) && id.length > SERVER.length) return id.slice(SERVER.length);
    return null;
}

/** The route a machine's relay is: "local" is direct, anything else a server. */
export function routeOfServer(serverId: string): RouteId {
    return serverId === "local" ? DIRECT : `${SERVER}${serverId}`;
}

/**
 * The route a camera's settings name, read off `reachVia`.
 *
 * This is the migration for every camera that existed before routes: its one
 * configured way in becomes its preferred route, so nothing changes for it until
 * that route actually fails and another one is known to work. Anything that is
 * not a server - "direct", the legacy "local", an empty or mangled value - is
 * direct, which is what those rows were already doing.
 */
export function preferredRoute(reachVia: string | null | undefined): RouteId {
    const server = relayServerOf((reachVia ?? "").trim());
    return server && server !== "local" ? `${SERVER}${server}` : DIRECT;
}

/** Whether a make has a cloud of its own that the vendor's app streams through. */
function vendorCloud(vendor: string): string | null {
    return vendor.startsWith("tapo") ? "tapo" : null;
}

/**
 * Every route a camera has, preferred first.
 *
 * Direct is always a candidate: the cheapest way in, and the one that comes back
 * when this machine rejoins the camera's network. Every machine already running
 * a camera relay is a candidate too, since a relay is how a server carries a
 * camera here at all. A Matter camera is tied to the bridge it was paired on, so
 * it keeps the one route it has. A make whose own app streams through the
 * vendor's cloud has that route listed, with why it cannot be used, so nobody is
 * left wondering why Polaris does not do what the phone app does.
 */
export function candidateRoutes(
    camera: { readonly reachVia: string | null; readonly vendor: string },
    relayServers: readonly string[],
    options: { readonly pinned?: boolean } = {}
): CameraRoute[] {
    const preferred = preferredRoute(camera.reachVia);
    const ids = options.pinned
        ? [preferred]
        : [preferred, DIRECT, ...relayServers.map(routeOfServer)];
    const routes: CameraRoute[] = [...new Set(ids)].map((id) => ({
        id,
        kind: id === DIRECT ? "direct" : "server",
        relayServer: relayServerOf(id),
        preferred: id === preferred,
        unavailable: null
    }));
    const cloud = vendorCloud(camera.vendor);
    if (cloud) {
        routes.push({
            id: `${CLOUD}${cloud}`,
            kind: "cloud",
            relayServer: null,
            preferred: false,
            unavailable: "noPermittedApi"
        });
    }
    return routes;
}

/** Add a sample, keeping the newest few. */
export function recordSample(health: RouteHealth | undefined, sample: RouteSample): RouteHealth {
    const samples = [...(health?.samples ?? []), sample].slice(-MAX_SAMPLES);
    return { samples, failures: sample.ok ? 0 : (health?.failures ?? 0) + 1 };
}

function median(values: readonly number[]): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function newest<T>(
    samples: readonly RouteSample[],
    pick: (sample: RouteSample) => T | null | undefined
) {
    for (let index = samples.length - 1; index >= 0; index -= 1) {
        const value = pick(samples[index]!);
        if (value !== null && value !== undefined) return value;
    }
    return null;
}

/** What a screen shows about a route's health. */
export interface RouteQuality {
    readonly latencyMs: number | null;
    readonly bitrateKbps: number | null;
    readonly droppedRatio: number | null;
    readonly width: number | null;
    readonly height: number | null;
    readonly lastOkAt: number | null;
}

export function routeQuality(health: RouteHealth | undefined): RouteQuality {
    const samples = health?.samples ?? [];
    const ok = samples.filter((sample) => sample.ok);
    return {
        latencyMs: median(
            ok.flatMap((sample) => (sample.latencyMs === null ? [] : [sample.latencyMs]))
        ),
        bitrateKbps: newest(ok, (sample) => sample.bitrateKbps),
        droppedRatio: newest(ok, (sample) => sample.droppedRatio),
        width: newest(ok, (sample) => sample.width),
        height: newest(ok, (sample) => sample.height),
        lastOkAt: ok.at(-1)?.at ?? null
    };
}

/**
 * How good a route is, or null when it cannot be used right now.
 *
 * Out of roughly 100. A route never measured is worth trying but scores below a
 * measured healthy one, so a known-good route is not abandoned for a guess.
 * Latency, dropped frames and recent failures cost; bitrate, capped, earns a
 * little, because a route that is carrying the full stream is the one that is
 * actually working; the camera's own preferred route wins ties.
 */
export function scoreRoute(route: CameraRoute, health: RouteHealth | undefined): number | null {
    if (route.unavailable) return null;
    if (health && health.failures >= DOWN_AFTER) return null;
    const bonus = route.preferred ? 5 : 0;
    const samples = health?.samples ?? [];
    if (samples.length === 0) return 50 + bonus;
    const quality = routeQuality(health);
    const failed = samples.filter((sample) => !sample.ok).length;
    const latency = Math.min(40, (quality.latencyMs ?? 200) / 10);
    const drops = Math.min(40, (quality.droppedRatio ?? 0) * 100);
    const bitrate = Math.min(10, (quality.bitrateKbps ?? 0) / 200);
    return Math.round(100 - latency - drops - failed * 10 + bitrate + bonus);
}

function steady(health: RouteHealth | undefined): boolean {
    const samples = health?.samples ?? [];
    return (
        samples.length >= STEADY_SAMPLES &&
        samples.slice(-STEADY_SAMPLES).every((sample) => sample.ok)
    );
}

/**
 * The routes that can be tried, best first.
 *
 * What a request walks when the active route fails mid-stream: it does not wait
 * for a probe to say which one is next.
 */
export function rankedRoutes(
    routes: readonly CameraRoute[],
    health: ReadonlyMap<RouteId, RouteHealth>
): CameraRoute[] {
    return routes
        .map((route) => ({ route, score: scoreRoute(route, health.get(route.id)) }))
        .filter((entry): entry is { route: CameraRoute; score: number } => entry.score !== null)
        .sort((left, right) => right.score - left.score)
        .map((entry) => entry.route);
}

/**
 * Which route carries the camera now.
 *
 * The active route is kept while it works. It is left at once when it is down,
 * for the best usable one. It is left for a better one only when that one has
 * answered `STEADY_SAMPLES` times running, scores `HYSTERESIS` points higher,
 * and the active route has had `MIN_DWELL_MS` to settle - which is what stops
 * two routes of similar quality from trading places every probe.
 */
export function selectRoute(
    routes: readonly CameraRoute[],
    health: ReadonlyMap<RouteId, RouteHealth>,
    current: ActiveRoute | null,
    now: number
): RouteChoice {
    const ranked = rankedRoutes(routes, health);
    const best = ranked[0] ?? null;
    const active = current ? routes.find((route) => route.id === current.id) : undefined;
    if (!active) {
        if (!best) return { id: current?.id ?? null, switched: false, reason: "none" };
        return { id: best.id, switched: best.id !== current?.id, reason: "initial" };
    }
    const activeScore = scoreRoute(active, health.get(active.id));
    if (activeScore === null) {
        const next = ranked.find((route) => route.id !== active.id) ?? null;
        if (!next) return { id: active.id, switched: false, reason: "none" };
        return { id: next.id, switched: true, reason: "failed" };
    }
    if (!best || best.id === active.id) return { id: active.id, switched: false, reason: "kept" };
    if (current && now - current.since < MIN_DWELL_MS)
        return { id: active.id, switched: false, reason: "kept" };
    const bestScore = scoreRoute(best, health.get(best.id)) ?? 0;
    if (bestScore - activeScore >= HYSTERESIS && steady(health.get(best.id)))
        return { id: best.id, switched: true, reason: "better" };
    return { id: active.id, switched: false, reason: "kept" };
}

/** A route's state as the screens name it. */
export type RouteState = "active" | "standby" | "down" | "untested" | "unavailable";

export function routeState(
    route: CameraRoute,
    health: RouteHealth | undefined,
    activeId: RouteId | null
): RouteState {
    if (route.unavailable) return "unavailable";
    if (route.id === activeId) return scoreRoute(route, health) === null ? "down" : "active";
    if (!health || health.samples.length === 0) return "untested";
    return scoreRoute(route, health) === null ? "down" : "standby";
}

/** One route as `GET .../routes` answers it. */
export interface RouteView {
    readonly id: RouteId;
    readonly kind: RouteKind;
    /** The server's name for a server route; null otherwise. */
    readonly name: string | null;
    readonly state: RouteState;
    readonly preferred: boolean;
    readonly unavailable: RouteUnavailable | null;
    readonly score: number | null;
    readonly quality: RouteQuality;
}

export interface RouteStatus {
    readonly active: RouteId | null;
    /** When the active route last changed, as ISO, or null for never. */
    readonly changedAt: string | null;
    readonly routes: readonly RouteView[];
}
