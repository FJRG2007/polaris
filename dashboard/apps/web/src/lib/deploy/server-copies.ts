/**
 * Copies of services on other servers, added and taken away by those servers.
 *
 * The autoscaler here stops with this machine or its connection, and a service that
 * cannot grow falls over on the day it is busiest. So the guard each server already
 * runs decides for it (`crates/polaris-hostd/src/copies.rs`); this says which services
 * it may do that for and within what range, and collects what it did.
 *
 * A release is handed over in steps, noted on its row, so that its visitors always
 * have somewhere to go:
 *
 * 1. the server is told about it, and writes for its edge which copies there are;
 * 2. once it has, the routes this sends name that entry instead of the copies;
 * 3. once the edge took those routes, the server may change the number.
 *
 * It is taken back the other way round. A new release belongs to nobody, so a deploy
 * never waits for any of this.
 *
 * Server-only.
 */

import { z } from "zod";
import { createHash } from "node:crypto";
import { Prisma, prisma } from "@polaris/db";
import { servingReleases } from "./releases";
import { inBatches } from "@/lib/chat/bounded";
import { STICKY_COOKIE } from "@polaris/deploy";
import { syncAppRoutes } from "@/lib/deploy-service";
import { singleCopyReason } from "./scaling-service";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { parseServerCopies, type ServerCopies } from "./replicas";
import { askServerGuard } from "@/lib/overload-guard/server-guard";
import {
    AUTOSCALED_ACTION_PREFIX,
    parseAppEdgeConfig,
    parseAutoscale,
    REPLICAS_MAX
} from "@polaris/core";

/** Servers asked at once, so one that hangs does not hold up the rest. */
const SERVER_LANES = 6;
/** How long a new copy may take to answer where the service does not say. */
const READY_SECONDS = 180;
/** What the server takes as a path to ask; the edge's own setting allows more. */
const PLAIN_PATH = /^\/[\x21-\x7e]{0,2047}$/;

/** It reads what it is told within a second or two, and then has to look around. */
const LET_GO_LOOKS = 8;
const LOOK_MS = 1_500;

const heldSchema = z.object({
    stamp: z.string(),
    /** Whether it can write for that server's edge at all. */
    edge: z.boolean(),
    services: z.array(
        z.object({
            id: z.string(),
            container: z.string(),
            copies: z.number().int().min(1).max(REPLICAS_MAX),
            live: z.boolean(),
            /** The ports the edge can already be led to. */
            ports: z.array(z.number().int().min(1).max(65_535))
        })
    ),
    events: z.array(
        z.object({
            seq: z.number().int().positive(),
            id: z.string().uuid(),
            at: z.number().int().min(0).max(4_102_444_800),
            why: z.enum(["range", "cpu", "failed", "full"]),
            from: z.number().int().min(0).max(REPLICAS_MAX),
            to: z.number().int().min(0).max(REPLICAS_MAX),
            cpu: z.number().int().min(0).nullable()
        })
    )
});
type Held = z.infer<typeof heldSchema>;

const WATCHED = {
    id: true,
    slug: true,
    autoscale: true,
    replicas: true,
    drainSeconds: true,
    edgeConfig: true,
    keepReleases: true,
    sourceType: true,
    desiredState: true,
    asleepSince: true,
    currentDeploymentId: true,
    environment: { select: { project: { select: { slug: true } } } },
    domains: {
        where: { enabled: true, deploymentId: null },
        select: { hostname: true, targetPort: true },
        orderBy: { createdAt: "asc" }
    },
    _count: { select: { volumes: true, alsoOn: true } }
} as const satisfies Prisma.ApplicationSelect;

type Watched = Prisma.ApplicationGetPayload<{ select: typeof WATCHED }>;

interface Release {
    readonly id: string;
    readonly replicas: number | null;
    readonly serverCopies: string | null;
}

interface Kept {
    readonly app: Watched;
    readonly release: Release;
    readonly container: string;
    readonly handed: ServerCopies | null;
    /** Whether its server should be deciding, as the service is set now. */
    readonly wanted: boolean;
}

/** Whether a service's number of copies is one a server may keep. */
export function mayKeepItself(
    app: Pick<
        Watched,
        | "autoscale"
        | "desiredState"
        | "asleepSince"
        | "keepReleases"
        | "sourceType"
        | "edgeConfig"
        | "domains"
        | "_count"
    >
): boolean {
    // Absent altogether where nobody ever set how it is balanced.
    const path = parseAppEdgeConfig(app.edgeConfig).balancing.healthPath ?? null;
    return (
        parseAutoscale(app.autoscale) !== null &&
        app.desiredState === "running" &&
        app.asleepSince === null &&
        singleCopyReason(app) === null &&
        // Its copies are led to by the edge. Calls from other services stay with the
        // first one, so for a service nobody else reaches they would do nothing.
        app.domains.length > 0 &&
        // Shared out over several servers, by names only Polaris knows.
        app._count.alsoOn === 0 &&
        (path === null || PLAIN_PATH.test(path))
    );
}

/** One service as the server reads it. The same shape as `copies.example.json`. */
export function copiesEntry(
    app: Pick<Watched, "id" | "autoscale" | "edgeConfig" | "drainSeconds" | "domains">,
    at: { readonly container: string; readonly copies: number; readonly live: boolean }
) {
    const range = parseAutoscale(app.autoscale);
    const { balancing } = parseAppEdgeConfig(app.edgeConfig);
    const host = app.domains[0]?.hostname;
    return {
        id: app.id,
        container: at.container,
        ports: [...new Set(app.domains.map((domain) => domain.targetPort))].sort((a, b) => a - b),
        sticky: balancing.sticky ? STICKY_COOKIE : null,
        healthPath: balancing.healthPath ?? null,
        // A wildcard is no name to ask for.
        host: host && !host.startsWith("*") ? host : null,
        answerSeconds: balancing.answerSeconds ?? null,
        readySeconds: balancing.startSeconds ?? READY_SECONDS,
        drainSeconds: app.drainSeconds ?? 0,
        copies: at.copies,
        // Taken back, it keeps what it has: no range to bring it into.
        min: at.live && range ? range.min : 1,
        max: at.live && range ? range.max : REPLICAS_MAX,
        cpuPercent: range?.cpuPercent ?? 100,
        live: at.live
    };
}

async function read(hostId: string): Promise<Held | null> {
    const answer = await askServerGuard(hostId, "copies-read");
    if (!answer || answer.code !== 0) return null;
    try {
        const parsed = heldSchema.safeParse(JSON.parse(answer.output));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** The services on a server its guard keeps or should. */
async function keptOn(hostId: string): Promise<Kept[]> {
    const apps = await prisma.application.findMany({
        where: {
            binnedAt: null,
            currentDeploymentId: { not: null },
            target: { kind: "host", hostId, runtime: "compose" }
        },
        orderBy: { id: "asc" },
        select: WATCHED
    });
    if (apps.length === 0) return [];
    const [releases, names] = await Promise.all([
        prisma.deployment.findMany({
            where: { id: { in: apps.flatMap((app) => app.currentDeploymentId ?? []) } },
            select: { id: true, replicas: true, serverCopies: true }
        }),
        servingReleases(apps)
    ]);
    const byId = new Map(releases.map((release) => [release.id, release]));
    return apps.flatMap((app) => {
        const release = byId.get(app.currentDeploymentId ?? "");
        const container = names.get(app.id)?.name;
        if (!release || !container) return [];
        const handed = parseServerCopies(release.serverCopies);
        const wanted = mayKeepItself(app);
        return wanted || handed ? [{ app, release, container, handed, wanted }] : [];
    });
}

async function note(release: Release, copies: ServerCopies | null): Promise<void> {
    await prisma.deployment.updateMany({
        where: { id: release.id },
        data: { serverCopies: copies ? JSON.stringify(copies) : null }
    });
}

/** Keep how many copies a server says there are of what it keeps. */
async function absorb(kept: readonly Kept[], held: Held): Promise<void> {
    for (const { app, release, container, handed } of kept) {
        const there = held.services.find((one) => one.container === container);
        if (!handed?.live || !there) continue;
        // The next release starts with as many, and within the range: the server may not
        // have brought its own into one that was just changed.
        const range = parseAutoscale(app.autoscale);
        const next = range
            ? Math.min(range.max, Math.max(range.min, there.copies))
            : there.copies;
        if (there.copies === release.replicas && next === app.replicas) continue;
        await prisma.$transaction([
            prisma.deployment.updateMany({
                where: { id: release.id },
                data: { replicas: there.copies }
            }),
            // Not when another release took its place meanwhile.
            prisma.application.updateMany({
                where: { id: app.id, currentDeploymentId: release.id },
                data: { replicas: next }
            })
        ]);
    }
}

/** The same id for the same event, so one collected twice is one line. */
function eventId(hostId: string, event: Held["events"][number]): string {
    const hex = createHash("sha256")
        .update(`${hostId}:${event.id}:${event.seq}:${event.at}`)
        .digest("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Write what a server did into its services' history, and let it forget it. */
async function keepEvents(hostId: string, { events }: Held): Promise<void> {
    if (events.length === 0) return;
    // Only of services that are on it: it speaks for no other.
    const known = new Set(
        (
            await prisma.application.findMany({
                where: {
                    id: { in: [...new Set(events.map((event) => event.id))] },
                    target: { hostId }
                },
                select: { id: true }
            })
        ).map((app) => app.id)
    );
    for (const event of events) {
        if (!known.has(event.id)) continue;
        const { count } = await prisma.activity.createMany({
            data: [
                {
                    id: eventId(hostId, event),
                    subjectType: "app",
                    subjectId: event.id,
                    action: `${AUTOSCALED_ACTION_PREFIX}${event.why}`,
                    fromValue: String(event.from),
                    toValue: String(event.to),
                    createdAt: new Date(event.at * 1000)
                }
            ],
            skipDuplicates: true
        });
        if (count === 0 || event.from === event.to) continue;
        await recordDeployAudit({
            // Nobody pressed anything: the server did it.
            actorId: null,
            action: "deploy.app.autoscale",
            targetType: "application",
            targetId: event.id,
            metadata: {
                from: event.from,
                to: event.to,
                signal: event.why,
                cpuPercent: event.cpu === null ? null : event.cpu / 100,
                by: "server"
            }
        });
    }
    await askServerGuard(hostId, "copies-done", String(events.at(-1)!.seq));
}

/** Tell a server what it keeps, when that is not what it holds. */
async function tell(hostId: string, kept: readonly Kept[], held: Held): Promise<boolean> {
    const services = kept.map(({ app, release, container, handed, wanted }) =>
        copiesEntry(app, {
            container,
            copies: release.replicas ?? app.replicas,
            live: wanted && handed?.live === true
        })
    );
    // The number is the server's own once it keeps it, and no news to it.
    const named = services.map((one) => (one.live ? { ...one, copies: 0 } : one));
    const stamp = createHash("sha256").update(JSON.stringify(named)).digest("hex");
    if (stamp === held.stamp || (services.length === 0 && held.stamp === "")) return true;
    const taken = await askServerGuard(hostId, "copies", JSON.stringify({ stamp, services }));
    if (taken?.code === 0) return true;
    console.error("polaris: a server did not take its services' copies:", taken?.output);
    return false;
}

const sameSet = (a: readonly number[], b: readonly number[]): boolean =>
    a.length === b.length && a.every((one) => b.includes(one));

/** Wait until a server leaves a service's copies alone, and what it says then. */
async function letGo(hostId: string, container: string): Promise<Held | null> {
    for (let look = 0; look < LET_GO_LOOKS; look += 1) {
        const held = await read(hostId);
        if (!held) return null;
        if (!held.services.find((entry) => entry.container === container)?.live) return held;
        await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
    }
    return null;
}

/** One look at a server: collect, tell, and take each release one step further. */
async function syncServer(hostId: string): Promise<boolean> {
    const held = await read(hostId);
    if (!held?.edge) return false;
    await absorb(await keptOn(hostId), held);
    await keepEvents(hostId, held);
    let kept = await keptOn(hostId);
    if (!(await tell(hostId, kept, held))) return false;

    let moved = false;
    for (const one of kept) {
        const { app, release, container, handed, wanted } = one;
        const there = held.services.find((entry) => entry.container === container);
        if (!wanted && handed) {
            // Told to leave it above. What it had changed by then counts.
            const after = await letGo(hostId, container);
            if (!after) continue;
            await absorb([one], after);
            await note(release, null);
            moved = true;
            continue;
        }
        if (!wanted || !there) continue;
        const ready = there.copies === (release.replicas ?? app.replicas);
        if (!handed && ready && there.ports.length > 0) {
            await note(release, { live: false, ports: there.ports });
            moved = true;
        } else if (handed && !sameSet(handed.ports, there.ports)) {
            // A port the edge can be led to now, or no longer.
            await note(release, { ...handed, ports: there.ports });
            moved = true;
        } else if (handed && !handed.live) {
            // Its routes could not be handed over last time.
            moved = true;
        }
    }
    if (moved) {
        const { unreachedHosts } = await syncAppRoutes({ retireHeld: false });
        if (unreachedHosts.has(hostId)) return true;
    }
    kept = await keptOn(hostId);
    for (const { release, handed, wanted } of kept)
        if (wanted && handed && !handed.live) await note(release, { ...handed, live: true });
    const now = await read(hostId);
    return now ? tell(hostId, await keptOn(hostId), now) : false;
}

const looking = new Map<string, Promise<boolean>>();

/** One look at a time per server in this process; a second waits for the first. */
function lookAt(hostId: string): Promise<boolean> {
    const before = looking.get(hostId) ?? Promise.resolve(true);
    const mine = before.then(() =>
        syncServer(hostId).catch((error: unknown) => {
            console.error("polaris: a server's copies could not be looked at:", error);
            return false;
        })
    );
    looking.set(hostId, mine);
    void mine.finally(() => {
        if (looking.get(hostId) === mine) looking.delete(hostId);
    });
    return mine;
}

/** Every server Polaris deploys to. Returns how many keep their own copies. */
export async function syncServerCopies(): Promise<{ servers: number; away: number }> {
    const targets = await prisma.deployTarget.findMany({
        where: {
            kind: "host",
            runtime: "compose",
            hostId: { not: null },
            host: { status: "active" }
        },
        select: { hostId: true }
    });
    const hosts = [...new Set(targets.flatMap((target) => target.hostId ?? []))];
    const synced = await inBatches(hosts, SERVER_LANES, lookAt);
    const servers = synced.filter(Boolean).length;
    return { servers, away: hosts.length - servers };
}

async function keeperOf(applicationId: string): Promise<string | null> {
    const app = await prisma.application.findUnique({
        where: { id: applicationId },
        select: { currentDeploymentId: true, target: { select: { hostId: true } } }
    });
    if (!app?.currentDeploymentId) return null;
    const release = await prisma.deployment.findUnique({
        where: { id: app.currentDeploymentId },
        select: { serverCopies: true }
    });
    return release?.serverCopies ? app.target.hostId : null;
}

/** Whether a service's own server decides how many copies there are. */
export async function keepsItself(applicationId: string): Promise<boolean> {
    return (await keeperOf(applicationId)) !== null;
}

/**
 * After a service was set in a way its server may not keep it any more - stopped, or a
 * number of its own - take it back before anything else touches its copies. False when
 * the server could not be asked, and it still keeps them.
 */
export async function takeBackCopies(applicationId: string): Promise<boolean> {
    const hostId = await keeperOf(applicationId);
    if (!hostId) return true;
    await lookAt(hostId);
    return !(await keepsItself(applicationId));
}

/** After somebody changes the range: tell its server now rather than within the
 *  minute. In the background, since the change is kept either way. */
export function refreshServerCopies(applicationId: string): void {
    void prisma.application
        .findUnique({
            where: { id: applicationId },
            select: { target: { select: { kind: true, hostId: true, runtime: true } } }
        })
        .then((app) =>
            app?.target.kind === "host" && app.target.runtime === "compose" && app.target.hostId
                ? lookAt(app.target.hostId)
                : undefined
        )
        .catch((error: unknown) => {
            console.error("polaris: a server could not be told of its copies:", error);
        });
}
