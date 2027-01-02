/**
 * One service running on several servers at once, so it goes on when one of them stops.
 *
 * Each of the others runs the release the service's own server runs, started from the
 * same image, and its edge answers the same addresses. Every pass brings them to the
 * release now serving, asks each for the service the way a visitor would, and leads the
 * addresses only to the ones that answer. When it is the service's own server that
 * stops, one of the others becomes its own: it already runs the same release, so
 * nothing is started and nobody notices.
 *
 * A name is only led to a server once that server has answered it with a good
 * certificate. With several servers behind a name no single one can prove it holds it,
 * so those certificates are ordered through DNS and handed to each
 * (see `tls/managed-certificates.ts`).
 *
 * Server-only.
 */

import * as dns from "./dns";
import * as plan from "./plan";
import { isReleaseImage } from "@polaris/deploy";
import { prisma, type Prisma } from "@polaris/db";
import { localDialHost } from "@/lib/deploy/dial";
import { serviceDnsTarget } from "@/lib/domain-dns";
import { copyImage } from "@/lib/server-moves/image";
import * as moveNames from "@/lib/server-moves/names";
import * as deployService from "@/lib/deploy-service";
import { neighborsOf } from "@/lib/private-paths/find";
import { targetFor } from "@/lib/server-moves/service";
import { recordDeployAudit } from "@/lib/deploy-audit";
import * as standbys from "@/lib/server-moves/standby";
import { checkDomain } from "@/lib/domain-health-probe";
import { DOWN_FOR_MS } from "@/lib/server-moves/standby-plan";
import { getPorts, type TargetRow } from "@/lib/deploy/runtime";
import { notifyOperators } from "@/lib/notifications/operators";
import { downSupersededReleases } from "@/lib/deploy/release-sweep";
import { requestManagedCertificates } from "@/lib/tls/managed-certificates";

const HOST = { select: { id: true, name: true, address: true, port: true } } as const;
const APP = {
    environment: { include: { project: true } },
    target: { include: { host: HOST } },
    volumes: { select: { id: true } },
    alsoOn: { include: { target: { include: { host: HOST } } }, orderBy: { createdAt: "asc" } }
} as const satisfies Prisma.ApplicationInclude;
type App = Prisma.ApplicationGetPayload<{ include: typeof APP }>;
type Row = App["alsoOn"][number];
type Target = App["target"];

interface Live {
    readonly id: string;
    readonly image: string | null;
    readonly replicas: number;
}

/** A row's own columns; one deleted meanwhile is nobody's any more. */
async function save(id: string, data: Prisma.ServiceServerUncheckedUpdateManyInput): Promise<void> {
    await prisma.serviceServer.updateMany({ where: { id }, data });
}

async function addressOf(target: Target): Promise<string | null> {
    return (await serviceDnsTarget(target, "server").catch(() => ({ ip: null }))).ip;
}

// ---------------------------------------------------------------------------
// The release
// ---------------------------------------------------------------------------

async function servingOf(app: App): Promise<Live | null> {
    if (!app.currentDeploymentId) return null;
    const row = await prisma.deployment.findUnique({
        where: { id: app.currentDeploymentId },
        select: { id: true, status: true, imageTag: true, imageKept: true, replicas: true }
    });
    if (row?.status !== "running") return null;
    const kept = row.imageKept && row.imageTag && isReleaseImage(row.imageTag);
    return { id: row.id, image: kept ? row.imageTag : null, replicas: row.replicas ?? app.replicas };
}

/** The rows a release is being started for in this process: each may carry an image of
 *  gigabytes, and the pass that notices a server going down must not wait for it. */
const starting = new Set<string>();

/** Bring the image from whichever server has it and answers. */
async function bringImage(app: App, row: Row, image: string): Promise<boolean> {
    const from = [app.target, ...app.alsoOn.filter((one) => one.imageTag === image && one.id !== row.id).map((one) => one.target)];
    let failure: unknown = null;
    for (const target of from) {
        try {
            if (await copyImage(target as TargetRow, row.target as TargetRow, row.ownerId, image))
                return true;
        } catch (error) {
            failure = error;
        }
    }
    if (failure) throw failure;
    return false;
}

async function startOn(app: App, row: Row, live: Live & { readonly image: string }): Promise<void> {
    const failed = (error: plan.SpreadProblem, detail: string | null = null) =>
        save(row.id, { error, detail: detail?.slice(0, 500) ?? null, failedAt: new Date() });
    try {
        if (!(await bringImage(app, row, live.image))) return failed("no-image");
    } catch (error) {
        console.error("polaris: an image could not be carried to a service's other server:", error);
        return failed("server-away");
    }
    const problem = await deployService.startReleaseOn({
        applicationId: app.id,
        ownerId: row.ownerId,
        targetId: row.targetId,
        releaseId: live.id
    });
    if (problem !== null) return failed("not-started", problem);
    await save(row.id, {
        deploymentId: live.id,
        replicas: live.replicas,
        imageTag: live.image,
        misses: 0,
        error: null,
        detail: null,
        failedAt: null
    });
    const { unreachedHosts } = await deployService.syncAppRoutes();
    // Its edge still leads to the copy before this one, which has to stay up then.
    if (row.target.hostId && unreachedHosts.has(row.target.hostId)) return;
    if (!row.deploymentId) return;
    await deployService.drainBeforeRetiring(app.drainSeconds);
    const ports = await getPorts(row.target as TargetRow, row.ownerId);
    try {
        await downSupersededReleases({ ...app, currentDeploymentId: live.id }, ports, []);
        if (row.imageTag && row.imageTag !== live.image)
            await ports.removeImage?.(row.imageTag).catch(() => undefined);
    } finally {
        await ports.dispose().catch(() => undefined);
    }
}

function bringUpToDate(app: App, row: Row, live: Live, now: number): void {
    if (row.leavingAt || starting.has(row.id)) return;
    if (row.deploymentId === live.id && row.replicas === live.replicas && !row.error) return;
    if (row.failedAt && now - row.failedAt.getTime() < plan.TRY_AGAIN_MS) return;
    const { image } = live;
    if (!image) {
        void save(row.id, { error: "no-image", detail: null, failedAt: new Date(now) });
        return;
    }
    starting.add(row.id);
    void startOn(app, row, { ...live, image })
        .catch(async (error: unknown) => {
            console.error("polaris: a service could not be started on another server:", error);
            await save(row.id, { error: "not-started", failedAt: new Date() }).catch(() => undefined);
        })
        .finally(() => starting.delete(row.id));
}

/** Take the service down on one of its other servers. */
async function downOn(row: Pick<Row, "id" | "applicationId" | "ownerId" | "targetId">): Promise<void> {
    await deployService.stopApplicationOnTarget(row.applicationId, row.ownerId, row.targetId);
    await save(row.id, { deploymentId: null, replicas: null, imageTag: null, proven: "[]", misses: 0 });
}

/** Take it down on every server but its own: it was stopped, or is being deleted. */
export async function downEverywhereElse(applicationId: string): Promise<void> {
    const rows = await prisma.serviceServer.findMany({
        where: { applicationId, deploymentId: { not: null } }
    });
    const ends = await Promise.allSettled(rows.map(downOn));
    const failed = ends.find((one) => one.status === "rejected");
    if (failed) throw failed.reason;
}

// ---------------------------------------------------------------------------
// Whether each answers
// ---------------------------------------------------------------------------

/** New addresses a server is tried with in one pass. */
const TRIED_AT_ONCE = 5;

const ask = (name: dns.AskedName, address: string) =>
    checkDomain({ hostname: plan.askedAs(name.hostname), https: name.https }, { address });

/** Ask one of the other servers for the service, and for the addresses it has not been
 *  seen answering yet. */
async function look(
    row: Row,
    ip: string | null,
    names: readonly dns.AskedName[],
    alive: (target: Target) => Promise<boolean>
): Promise<{ misses: number; proven: string[] }> {
    if (!ip || !row.deploymentId) return { misses: row.misses, proven: [] };
    const known = plan.readProven(row.proven);
    const asked = names.filter((name) => name.how !== "edge");
    const seen = asked.filter((name) => known.includes(name.hostname));
    const [first] = seen;
    // Its public address may not be reachable from inside the network it is on.
    const at = row.target.kind === "local" ? ((await localDialHost()) ?? ip) : ip;
    const answered = first
        ? plan.answersFor(await ask(first, at))
        : await alive(row.target);
    const proven = seen.map((name) => name.hostname);
    if (answered) {
        const fresh = asked
            .filter((name) => name.how === "everywhere" && !known.includes(name.hostname))
            .slice(0, TRIED_AT_ONCE);
        const tried = await Promise.all(fresh.map((name) => ask(name, at)));
        proven.push(
            ...fresh.filter((_, at) => plan.answersFor(tried[at]!)).map((name) => name.hostname)
        );
    }
    return { misses: answered ? 0 : row.misses + 1, proven };
}

/** Whether the service's own server answers for it. */
async function ownAnswers(app: App, ip: string | null, names: readonly dns.AskedName[]): Promise<boolean> {
    const name = names.find((one) => one.how === "everywhere" || one.how === "dns");
    if (app.target.kind !== "local") {
        if (!name || !ip) return true;
        const said = await ask(name, ip);
        return plan.answersFor(said) || plan.onlyCertificate(said);
    }
    // On this machine an edge that cannot be asked from here says nothing about it.
    const here = name ? await localDialHost() : null;
    if (!name || !here) return true;
    const health = await ask(name, here);
    return health.code === null || plan.answersFor(health);
}

// ---------------------------------------------------------------------------
// Its own server stopped
// ---------------------------------------------------------------------------

/** Make another server the service's own. It runs the same release already. */
async function takeOver(app: App, to: Row): Promise<boolean> {
    const done = await prisma.$transaction(async (tx) => {
        const taken = await tx.application.updateMany({
            where: {
                id: app.id,
                targetId: app.targetId,
                currentDeploymentId: to.deploymentId
            },
            data: { targetId: to.targetId }
        });
        if (taken.count === 0) return false;
        await tx.deployment.updateMany({
            where: { id: to.deploymentId! },
            data: { targetId: to.targetId }
        });
        // The one that stopped is still one of its servers, and comes back as such.
        await tx.serviceServer.updateMany({
            where: { id: to.id },
            data: {
                targetId: app.targetId,
                misses: plan.MISSES_OUT,
                proven: "[]",
                error: null,
                failedAt: null
            }
        });
        return true;
    });
    if (!done) return false;
    await deployService.syncAppRoutes();
    const { ownerId, orgId } = app.environment.project;
    // A free address spells the server that stopped: it gets one of the new one.
    const input = { applicationId: app.id, owner: { ownerId, orgId }, from: app.target, to: to.target };
    try {
        const spelled = (await moveNames.planNames(input, true)).filter(
            (name) => name.how === "replaced"
        );
        if (spelled.length > 0 && (await moveNames.moveNames(spelled, input)).added)
            await deployService.syncAppRoutes();
    } catch (error) {
        console.error("polaris: a service was given no free address on its new server:", error);
    }
    await recordDeployAudit({
        actorId: null,
        action: "deploy.app.move",
        targetType: "application",
        targetId: app.id,
        metadata: { from: app.targetId, to: to.targetId, serverDown: true }
    });
    await notifyOperators({
        permission: "system.manage",
        event: "server.failover",
        title: "",
        body: "",
        say: (t) => {
            const words = {
                service: app.name,
                from: standbys.labelOf(app.target) || t("overload.thisServer"),
                to: standbys.labelOf(to.target) || t("overload.thisServer")
            };
            return { title: t("failover.title", words), body: t("failover.alreadyThere", words) };
        },
        level: "warning",
        href: "/apps/deploy",
        metadata: { applicationId: app.id },
        condition: `failover:${app.id}`
    });
    return true;
}

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

/** One that was taken off goes once nobody is led to it any more. */
async function finishLeaving(row: Row, led: boolean, now: number): Promise<boolean> {
    if (!row.leavingAt || starting.has(row.id)) return false;
    const since = now - row.leavingAt.getTime();
    if (since < plan.LEAVE_MS || (led && since < plan.LET_GO_MS)) return false;
    try {
        await downOn(row);
    } catch (error) {
        if (since < plan.LET_GO_MS) return false;
        console.error("polaris: a server was let go of with a service still on it:", error);
    }
    await prisma.serviceServer.deleteMany({ where: { id: row.id, leavingAt: { not: null } } });
    return true;
}

/** When certificates were last asked for a service's sake. */
const askedForCertificates = new Map<string, number>();

async function lookAt(id: string, alive: (target: Target) => Promise<boolean>, now: number) {
    const app = await prisma.application.findUnique({ where: { id }, include: APP });
    if (!app || app.alsoOn.length === 0) return;
    const move = await prisma.serverMove.findUnique({
        where: { openKey: app.id },
        select: { state: true }
    });
    if (move && move.state !== "settling") return;
    // It was moved onto one of them: that one is its own now.
    const [own, rows] = [
        app.alsoOn.filter((row) => row.targetId === app.targetId),
        app.alsoOn.filter((row) => row.targetId !== app.targetId)
    ];
    for (const row of own) await prisma.serviceServer.deleteMany({ where: { id: row.id } });
    if (app.binnedAt || app.desiredState === "stopped" || !app.currentDeploymentId) {
        await downEverywhereElse(app.id);
        await prisma.serviceServer.deleteMany({
            where: { applicationId: app.id, leavingAt: { not: null } }
        });
        return;
    }
    const live = await servingOf(app);
    const spread = plan.readSpread(app.spread);
    const names = await dns.namesOf(app.id, app.target, spread.names);
    const [ownIp, ownAlive, ownGood] = await addressOf(app.target).then(async (ip) => [
        ip,
        await alive(app.target),
        await ownAnswers(app, ip, names)
    ] as const);
    const misses = ownAlive && ownGood ? 0 : spread.misses + 1;
    const missedSince = ownAlive ? null : (spread.missedSince ?? new Date(now).toISOString());

    const looked = await Promise.all(
        rows.map(async (row) => {
            const refusal = plan.spreadRefusal({ ...app, other: row.target });
            const error = refusal ?? (plan.readProblem(row.error) && row.error);
            if (refusal && row.error !== refusal) await save(row.id, { error: refusal });
            const ip = await addressOf(row.target);
            const seen = await look(row, ip, names, alive);
            await save(row.id, { misses: seen.misses, proven: JSON.stringify(seen.proven) });
            const healthy =
                !row.leavingAt && !error && !!row.deploymentId && seen.misses < plan.MISSES_OUT;
            if (live && !refusal) bringUpToDate(app, row, live, now);
            const out = seen.misses >= plan.MISSES_OUT;
            const turned = out !== row.misses >= plan.MISSES_OUT;
            return { row, ip, healthy, turned, proven: seen.proven };
        })
    );

    // Its own server is gone, not only the service on it, and Polaris hears the others.
    const heir = looked.find(
        (one) => one.healthy && one.row.misses === 0 && one.row.deploymentId === app.currentDeploymentId
    );
    if (
        heir &&
        app.target.kind !== "local" &&
        missedSince &&
        now - Date.parse(missedSince) >= DOWN_FOR_MS &&
        (await standbys.hearsAnything(app.target, heir.row.target)) &&
        (await takeOver(app, heir.row))
    ) {
        await keep(app.id, {
            ...spread,
            misses: 0,
            missedSince: null,
            tookOverAt: new Date(now).toISOString(),
            tookOverFrom: standbys.labelOf(app.target)
        });
        return;
    }

    const places: plan.Place[] = [
        { ip: ownIp, healthy: misses < plan.MISSES_OUT, proven: null },
        ...looked
    ];
    const ours = new Set(spread.ours);
    if (ownIp) ours.add(ownIp);
    const { ownerId, orgId } = app.environment.project;
    const led: plan.SpreadName[] = [];
    for (const { https: _, ...name } of names) {
        const wanted =
            name.how === "everywhere" || name.how === "dns" ? plan.ledTo(name.hostname, places) : null;
        if (!wanted) {
            led.push(name);
            continue;
        }
        for (const ip of wanted) ours.add(ip);
        led.push(
            await dns
                .leadTo(name, wanted, [...ours], { ownerId, orgId }, now)
                .catch((error: unknown) => {
                    console.warn(`polaris: ${name.hostname} was not led to its servers:`, error);
                    return name;
                })
        );
    }
    await keep(app.id, { ...spread, misses, missedSince, ours: [...ours], names: led });

    // Polaris's own edge shares out what it answers over the servers that do.
    const ownTurned = misses >= plan.MISSES_OUT !== spread.misses >= plan.MISSES_OUT;
    if (names.some((name) => name.how === "edge") && (ownTurned || looked.some((one) => one.turned)))
        await deployService.syncAppRoutes();

    // Ordered from what was just written down, once a server is waiting for one.
    const waiting = looked.some(
        (one) =>
            one.healthy &&
            led.some((name) => name.how === "everywhere" && !one.proven.includes(name.hostname))
    );
    if (waiting && now - (askedForCertificates.get(app.id) ?? 0) >= plan.TRY_AGAIN_MS) {
        askedForCertificates.set(app.id, now);
        requestManagedCertificates();
    }

    let gone = 0;
    for (const { row, ip } of looked)
        if (await finishLeaving(row, led.some((name) => ip !== null && name.written.includes(ip)), now))
            gone += 1;
    if (gone > 0) await deployService.syncAppRoutes();
    if (gone > 0 && gone === rows.length)
        await dns.giveBackRecords(led, ownIp, { ownerId, orgId });
}

async function keep(applicationId: string, spread: plan.Spread): Promise<void> {
    await prisma.application.updateMany({
        where: { id: applicationId },
        data: { spread: JSON.stringify(spread) }
    });
}

/** Services being looked at in this process, so a pass and a press do not overlap. */
const looking = new Set<string>();

async function lookOnce(id: string, alive: (target: Target) => Promise<boolean>, now: number) {
    if (looking.has(id)) return;
    looking.add(id);
    try {
        await lookAt(id, alive, now);
    } catch (error) {
        console.error("polaris: a service's other servers could not be looked at:", error);
    } finally {
        looking.delete(id);
    }
}

function askedOnce(): (target: Target) => Promise<boolean> {
    const asked = new Map<string, Promise<boolean>>();
    return (target) => {
        const known = asked.get(target.id) ?? standbys.answers(target);
        asked.set(target.id, known);
        return known;
    };
}

/** Services looked at side by side: a silent server holds each for a few seconds. */
const SIDE_BY_SIDE = 8;

/** Every service that runs on more than one server. */
export async function sweepServiceServers(now = Date.now()): Promise<number> {
    const queue = await prisma.serviceServer.groupBy({ by: ["applicationId"] });
    const count = queue.length;
    const alive = askedOnce();
    await Promise.all(
        Array.from({ length: SIDE_BY_SIDE }, async () => {
            for (let one = queue.shift(); one; one = queue.shift())
                await lookOnce(one.applicationId, alive, now);
        })
    );
    return count;
}

/** Look at one service now: it has just been deployed, stopped or given a server. */
export function followNow(applicationId: string): void {
    void lookOnce(applicationId, askedOnce(), Date.now());
}

// ---------------------------------------------------------------------------
// The setting
// ---------------------------------------------------------------------------

export interface ServiceServersView {
    /** Why this service cannot run on more than one, or null. */
    readonly refusal: plan.SpreadProblem | null;
    readonly servers: readonly {
        /** Null for the service's own. */
        readonly id: string | null;
        /** Empty for the one Polaris runs on. */
        readonly name: string;
        readonly state: "running" | "starting" | "updating" | "waiting" | "down" | "leaving" | "problem";
        readonly problem: plan.SpreadProblem | null;
        readonly detail: string | null;
    }[];
    readonly names: readonly {
        readonly hostname: string;
        readonly how: plan.SpreadName["how"];
    }[];
    readonly tookOver: { readonly from: string; readonly at: string } | null;
}

async function owned(applicationId: string, ownerId: string): Promise<App | null> {
    return prisma.application.findFirst({
        where: { id: applicationId, environment: { project: { ownerId } } },
        include: APP
    });
}

function stateOf(app: App, row: Row, names: readonly plan.SpreadName[]) {
    if (row.leavingAt) return "leaving" as const;
    if (row.error) return "problem" as const;
    if (!row.deploymentId) return "starting" as const;
    if (row.misses >= plan.MISSES_OUT) return "down" as const;
    if (row.deploymentId !== app.currentDeploymentId) return "updating" as const;
    const proven = plan.readProven(row.proven);
    return names.some((one) => one.how === "everywhere" && !proven.includes(one.hostname))
        ? ("waiting" as const)
        : ("running" as const);
}

export async function serviceServersView(
    applicationId: string,
    ownerId: string
): Promise<ServiceServersView | null> {
    const app = await owned(applicationId, ownerId);
    if (!app) return null;
    const spread = plan.readSpread(app.spread);
    const names = app.alsoOn.length > 0 ? await dns.namesOf(app.id, app.target, spread.names) : [];
    return {
        refusal: plan.spreadRefusal({ ...app, other: null }),
        servers: [
            {
                id: null,
                name: standbys.labelOf(app.target),
                state: spread.misses >= plan.MISSES_OUT && app.alsoOn.length > 0 ? "down" : "running",
                problem: null,
                detail: null
            },
            ...app.alsoOn.map((row) => ({
                id: row.id,
                name: standbys.labelOf(row.target),
                state: stateOf(app, row, names),
                problem: plan.readProblem(row.error),
                detail: row.detail
            }))
        ],
        names: names.map(({ hostname, how }) => ({ hostname, how })),
        tookOver:
            spread.tookOverAt && app.alsoOn.length > 0
                ? { from: spread.tookOverFrom ?? "", at: spread.tookOverAt }
                : null
    };
}

/** Run the service on one more server. Answers why not when it cannot. */
export async function addServer(input: {
    readonly applicationId: string;
    readonly ownerId: string;
    readonly actorId: string;
    readonly serverId: string;
}): Promise<plan.SpreadProblem | "missing" | null> {
    const app = await owned(input.applicationId, input.ownerId);
    const target = app && (await targetFor(input.serverId, input.ownerId));
    if (!app || !target) return "missing";
    const refusal = plan.spreadRefusal({ ...app, other: target });
    if (refusal) return refusal;
    if ((await neighborsOf(app, "path")).length > 0) return "neighbors";
    // A standby waits for the service's server to go down; these already answer.
    if (await prisma.serverStandby.findUnique({ where: { applicationId: app.id } }))
        await standbys.setStandby({ ...input, serverId: null });
    await prisma.serviceServer.upsert({
        where: { applicationId_targetId: { applicationId: app.id, targetId: target.id } },
        create: {
            applicationId: app.id,
            ownerId: input.ownerId,
            actorId: input.actorId,
            targetId: target.id
        },
        update: { leavingAt: null, error: null, detail: null, failedAt: null }
    });
    await recordDeployAudit({
        actorId: input.actorId,
        action: "deploy.app.server.add",
        targetType: "application",
        targetId: app.id,
        metadata: { serverId: input.serverId }
    });
    followNow(app.id);
    return null;
}

/** Stop running it on one of its other servers, once nobody is led there. */
export async function removeServer(input: {
    readonly applicationId: string;
    readonly ownerId: string;
    readonly actorId: string;
    readonly id: string;
}): Promise<boolean> {
    const app = await owned(input.applicationId, input.ownerId);
    const row = app?.alsoOn.find((one) => one.id === input.id);
    if (!app || !row) return false;
    await save(row.id, { leavingAt: row.leavingAt ?? new Date() });
    await recordDeployAudit({
        actorId: input.actorId,
        action: "deploy.app.server.remove",
        targetType: "application",
        targetId: app.id,
        metadata: { server: standbys.labelOf(row.target) || "local" }
    });
    followNow(app.id);
    return true;
}
