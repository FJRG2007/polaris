/**
 * Moving a running service to another server - the server half: the record, the
 * worker that carries it through its states, and the two moments the deploy
 * pipeline asks about (right before the new copy starts, and when it takes over).
 *
 * A move is a row and a worker, like a storage move: the row says how far it got,
 * so an update of Polaris in the middle costs nothing but time. See `plan.ts` for
 * the states and why no path loses data. Authorization is the caller's.
 *
 * Server-only.
 */

import * as plan from "./plan";
import * as copy from "./copy";
import * as names from "./names";
import * as hooks from "./hooks";
import { rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { prisma, type Prisma } from "@polaris/db";
import { neighborsOf } from "@/lib/private-paths/find";
import { holdsImage, stageImage } from "./image";
import * as paths from "@/lib/private-paths/service";
import * as deployService from "@/lib/deploy-service";
import { storageHeld } from "@/lib/storage-moves/hold";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { volumeAt } from "@/lib/apps/install-duplicate";
import { BLOCKING_STATES } from "@/lib/storage-moves/plan";
import { volumeMountSource } from "@/lib/deploy-volume-service";
import { getPorts, type TargetRow } from "@/lib/deploy/runtime";
import { currentReleaseRef, serviceRef } from "@/lib/deploy/releases";
import { getOrCreateHostTarget, getOrCreateLocalTarget } from "@/lib/deploy-target-service";
import {
    isReleaseImage,
    parseContainerState,
    releaseBase,
    type AppDeployPlan,
    type RuntimeContext,
    type RuntimePorts
} from "@polaris/deploy";

const LEASE_MS = 5 * 60_000;
const HEARTBEAT_MS = 60_000;
const POLL_MS = 3_000;
/** How many looks a release that is up gets to take the service over. */
const TAKE_OVER_POLLS = 40;
/** How long a server may take to answer before the move is refused. */
const REACH_MS = 20_000;

export class LeaseLost extends Error {}

export class MoveFailed extends Error {
    public constructor(public readonly problem: plan.MoveProblem) {
        super(problem.code);
        this.name = "MoveFailed";
    }
}

const APP = {
    environment: { include: { project: true } },
    target: { include: { host: { select: { id: true, name: true, address: true } } } },
    volumes: { orderBy: { createdAt: "asc" } }
} as const satisfies Prisma.ApplicationInclude;

type MovingApp = Prisma.ApplicationGetPayload<{ include: typeof APP }>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Starting one
// ---------------------------------------------------------------------------

export type StartResult =
    | { readonly id: string }
    /** Nothing was running, so there was nothing to carry over. */
    | { readonly done: true }
    | { readonly refused: plan.MoveRefusal; readonly detail?: string };

export async function targetFor(serverId: string, ownerId: string) {
    if (!serverId || serverId === "local") return getOrCreateLocalTarget(ownerId);
    const host = await prisma.host.findFirst({
        where: { id: serverId, ownerId },
        select: { id: true, name: true }
    });
    return host ? getOrCreateHostTarget(host.id, ownerId, host.name) : null;
}

/** Whether a server answers and can run a container right now. */
export async function reachable(target: TargetRow, ownerId: string): Promise<boolean> {
    let ports: RuntimePorts | undefined;
    try {
        ports = await getPorts(target, ownerId, AbortSignal.timeout(REACH_MS));
        await ports.releaseContainers?.();
        return true;
    } catch {
        return false;
    } finally {
        await ports?.dispose().catch(() => undefined);
    }
}

/** Whether two servers are one machine connected twice: the same container is on both.
 *  Copying a volume onto itself would clear the files a running service is using, and
 *  undoing it would take that service down. */
export async function oneMachine(
    from: TargetRow,
    to: TargetRow,
    ownerId: string,
    container: string
): Promise<boolean> {
    const idOn = async (target: TargetRow) => {
        const ports = await getPorts(target, ownerId);
        try {
            const seen = await ports.inspect(container).catch(() => null);
            return (seen as { Id?: unknown } | null)?.Id ?? null;
        } finally {
            await ports.dispose().catch(() => undefined);
        }
    };
    const [old, next] = await Promise.all([idOn(from), idOn(to)]);
    return old !== null && old === next;
}

type Refused = Extract<StartResult, { refused: unknown }>;

/** Everything that would refuse a move, asked without starting it. */
async function checkServerMove(input: {
    applicationId: string;
    ownerId: string;
    serverId: string;
}): Promise<Refused | { app: MovingApp; to: NonNullable<Awaited<ReturnType<typeof targetFor>>> }> {
    const app = await prisma.application.findFirst({
        where: {
            id: input.applicationId,
            environment: { project: { ownerId: input.ownerId } }
        },
        include: APP
    });
    if (!app) return { refused: "missing" };
    const to = await targetFor(input.serverId, input.ownerId);
    if (!to) return { refused: "missing" };
    if (to.id === app.targetId) return { refused: "same-server" };
    if (!app.currentDeploymentId) return { app, to };
    if (app.target.runtime === "swarm" || to.runtime === "swarm") return { refused: "swarm" };
    if (app.sourceType === "compose") return { refused: "compose-file" };
    const beside = await neighborsOf(app);
    if (beside.length > 0) return { refused: "neighbors", detail: beside.join(", ") };
    if (storageHeld(app.id)) return { refused: "busy" };
    const [storage, deploying] = await Promise.all([
        prisma.storageMove.count({
            where: { applicationId: app.id, state: { in: [...BLOCKING_STATES] } }
        }),
        prisma.deployment.count({
            where: {
                deployableType: "application",
                deployableId: app.id,
                status: { in: ["queued", "deploying"] }
            }
        })
    ]);
    if (storage > 0) return { refused: "busy" };
    if (deploying > 0) return { refused: "deploying" };
    const [oldAnswers, newAnswers] = await Promise.all([
        reachable(app.target as TargetRow, input.ownerId),
        reachable(to as TargetRow, input.ownerId)
    ]);
    if (!newAnswers) return { refused: "new-server-away" };
    if (!oldAnswers) return { refused: "old-server-away" };
    const { name } = await currentReleaseRef(app);
    if (await oneMachine(app.target as TargetRow, to as TargetRow, input.ownerId, name))
        return { refused: "same-server" };
    return { app, to };
}

/** What moving a service would be like, said before anything is touched. */
export async function serverMoveForecast(input: {
    applicationId: string;
    ownerId: string;
    serverId: string;
}): Promise<plan.MoveForecast> {
    const checked = await checkServerMove(input);
    if ("refused" in checked) return checked;
    const { app, to } = checked;
    if (!app.currentDeploymentId) return { cut: "stopped", manual: [], replaced: [] };
    const found = await names.planNames(
        await nameInput({ fromTargetId: app.targetId, toTargetId: to.id }, app),
        true
    );
    const running = app.desiredState !== "stopped";
    return {
        cut: !running ? "stopped" : app.volumes.length > 0 ? "waits" : "none",
        manual: found
            .filter((name) => name.how === "manual")
            .map((name) => ({ hostname: name.hostname, to: name.to })),
        replaced: found.filter((name) => name.how === "replaced").map((name) => name.hostname)
    };
}

export async function startServerMove(input: {
    applicationId: string;
    ownerId: string;
    actorId: string;
    serverId: string;
}): Promise<StartResult> {
    const checked = await checkServerMove(input);
    if ("refused" in checked) return checked;
    const { app, to } = checked;
    if (!app.currentDeploymentId) {
        await deployService.setApplicationServer(app.id, input.ownerId, input.serverId);
        return { done: true };
    }

    let row: { id: string };
    try {
        row = await prisma.serverMove.create({
            data: {
                applicationId: app.id,
                openKey: app.id,
                ownerId: input.ownerId,
                actorId: input.actorId,
                fromTargetId: app.targetId,
                toTargetId: to.id,
                fromLabel: app.target.host?.name ?? "",
                toLabel: to.kind === "local" ? "" : to.name,
                fromDeploymentId: app.currentDeploymentId,
                running: app.desiredState !== "stopped"
            },
            select: { id: true }
        });
    } catch {
        // One is open already: the unique key is what says so.
        return { refused: "busy" };
    }
    await recordDeployAudit({
        actorId: input.actorId,
        action: "deploy.app.move",
        targetType: "application",
        targetId: app.id,
        metadata: { from: app.targetId, to: to.id, move: row.id }
    });
    kick(row.id);
    return { id: row.id };
}

/**
 * Start a service on its backup server because its own stopped answering. The same
 * move, with nothing asked of the old server: what that one still runs is taken down
 * when it is back. Only for a service with no files on it (see `standby.ts`). False
 * when the service is already on its way somewhere.
 */
export async function startOnStandby(app: {
    readonly id: string;
    readonly ownerId: string;
    readonly actorId: string | null;
    readonly currentDeploymentId: string;
    readonly from: { readonly id: string; readonly label: string };
    readonly to: { readonly id: string; readonly label: string };
}): Promise<boolean> {
    let row: { id: string };
    try {
        row = await prisma.serverMove.create({
            data: {
                applicationId: app.id,
                openKey: app.id,
                ownerId: app.ownerId,
                actorId: app.actorId,
                fromTargetId: app.from.id,
                toTargetId: app.to.id,
                fromLabel: app.from.label,
                toLabel: app.to.label,
                fromDeploymentId: app.currentDeploymentId,
                running: true,
                lost: true
            },
            select: { id: true }
        });
    } catch {
        return false;
    }
    await recordDeployAudit({
        actorId: null,
        action: "deploy.app.move",
        targetType: "application",
        targetId: app.id,
        metadata: { from: app.from.id, to: app.to.id, move: row.id, serverDown: true }
    });
    kick(row.id);
    return true;
}

export function kick(id: string): void {
    void runServerMove(id).catch((error: unknown) =>
        console.error("polaris: a server move failed to run:", error)
    );
}

/** The job behind the button: every open move whose worker went away, and every one
 *  waiting for DNS. */
export async function sweepServerMoves(): Promise<{ resumed: number }> {
    const rows = await prisma.serverMove.findMany({
        where: {
            state: { in: [...plan.OPEN_STATES] },
            OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }]
        },
        select: { id: true },
        orderBy: { updatedAt: "asc" },
        take: 20
    });
    for (const row of rows) kick(row.id);
    return { resumed: rows.length };
}

// ---------------------------------------------------------------------------
// The worker
// ---------------------------------------------------------------------------

export interface Held {
    readonly id: string;
    readonly lease: string;
}

async function takeLease(id: string): Promise<string | null> {
    const now = new Date();
    const token = randomUUID();
    const taken = await prisma.serverMove.updateMany({
        where: { id, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
        data: { leaseUntil: new Date(now.getTime() + LEASE_MS), leaseToken: token }
    });
    return taken.count === 1 ? token : null;
}

/**
 * Write to the move as the worker that holds it, which keeps holding it. The lease goes
 * with every write: an update with nothing to set is one Prisma never sends, and its count
 * of none would read here as the move having been taken by another worker.
 */
export async function save(held: Held, data: Prisma.ServerMoveUpdateManyMutationInput): Promise<void> {
    const written = await prisma.serverMove.updateMany({
        where: { id: held.id, leaseToken: held.lease },
        data: { leaseUntil: new Date(Date.now() + LEASE_MS), ...data }
    });
    if (written.count === 0) throw new LeaseLost();
}

/** Carry one move as far as it can go right now. */
export async function runServerMove(id: string): Promise<void> {
    const lease = await takeLease(id);
    if (!lease) return;
    const held: Held = { id, lease };
    const beat = setInterval(() => {
        void save(held, {}).catch(() => undefined);
    }, HEARTBEAT_MS);
    beat.unref?.();
    try {
        for (;;) {
            const row = await prisma.serverMove.findFirst({ where: { id, leaseToken: lease } });
            const state = row ? plan.readState(row.state) : null;
            if (!row || !state || !plan.OPEN_STATES.includes(state)) return;
            try {
                if ((await step(held, row, state)) === "wait") return;
            } catch (error) {
                if (error instanceof LeaseLost) return;
                await failStep(held, row, state, error);
                if (state === "settling" || state === "rolling-back") return;
            }
        }
    } finally {
        clearInterval(beat);
        await prisma.serverMove
            .updateMany({
                where: { id, leaseToken: lease },
                data: { leaseUntil: null, leaseToken: null }
            })
            .catch(() => undefined);
    }
}

async function failStep(
    held: Held,
    row: hooks.MoveRow,
    state: plan.ServerMoveState,
    error: unknown
): Promise<void> {
    const known = error instanceof MoveFailed || error instanceof copy.CopyFailed;
    if (!known) console.error(`polaris: server move ${row.id} failed at ${state}:`, error);
    // The service already runs on the new server: what is left is tidying, and it
    // is tried again on the next pass, until the old server has been away so long
    // that nobody is waiting for it.
    if (state === "settling") {
        const since = Date.now() - (row.switchedAt ?? row.updatedAt).getTime();
        if (since > 2 * plan.MANUAL_LIMIT_MS)
            await save(held, {
                state: "finished",
                openKey: null,
                finishedAt: new Date(),
                error: JSON.stringify({ code: "old-server-away" } satisfies plan.MoveProblem)
            });
        return;
    }
    // Undoing it is what brings the service back, so a server that did not answer
    // is asked again rather than left with the service stopped.
    if (state === "rolling-back" && row.stoppedAt && !plan.givesUpUndoing(row.stoppedAt, new Date()))
        return;
    // Read again: the deploy of the new copy writes down what stopped it, and that says
    // more than the deploy having failed.
    const now = await prisma.serverMove.findUnique({
        where: { id: row.id },
        select: { error: true }
    });
    const first = plan.readProblem(now?.error ?? null);
    const problem: plan.MoveProblem =
        state === "rolling-back"
            ? { ...(first ?? { code: "unexpected" }), notRestarted: row.stoppedAt !== null }
            : (first ?? (known ? error.problem : { code: "unexpected" }));
    const next = plan.afterFailure(state);
    // Only over the state it failed in: the new copy may have taken over in between,
    // and undoing that would start the old one beside it.
    const written = await prisma.serverMove.updateMany({
        where: { id: held.id, leaseToken: held.lease, state },
        data: {
            state: next,
            error: JSON.stringify(problem),
            ...(next === "failed" ? { openKey: null, finishedAt: new Date() } : {})
        }
    });
    if (written.count > 0 && next === "failed") hooks.releaseMoving(row.id);
}

async function step(
    held: Held,
    row: hooks.MoveRow,
    state: plan.ServerMoveState
): Promise<"next" | "wait"> {
    if (row.kind === "database")
        return (await import("./database")).stepDatabase(held, row, state);
    const app = await prisma.application.findUnique({
        where: { id: row.applicationId },
        include: APP
    });
    if (!app) {
        // The service was deleted, and took its containers with it.
        await stopLeft(row).catch(() => undefined);
        await save(held, { state: "finished", openKey: null, finishedAt: new Date() });
        return "next";
    }
    if (state === "queued") {
        // First of all: a service that could not reach its database there never moves.
        // One whose server is gone starts with what already answers.
        if (!row.lost) await openPaths(row, app);
        const front = (await holdsVisitors(row, app)) ? "ready" : null;
        const found = await names.planNames(await nameInput(row, app));
        await save(held, { state: "copying", names: JSON.stringify(found), front });
        return "next";
    }
    if (state === "copying") {
        await copyLive(held, row, app);
        // With visitors handed over, an old answer from DNS still leads to the service.
        if (row.running && app.volumes.length > 0 && !row.front) await waitForNames(held, row);
        await save(held, { state: "releasing" });
        return "next";
    }
    if (state === "releasing") return releaseOnNew(held, row, app);
    if (state === "rolling-back") {
        await rollBack(row, app);
        await save(held, { state: "failed", openKey: null, finishedAt: new Date() });
        hooks.releaseMoving(row.id);
        return "next";
    }
    return settle(held, row, app);
}

export async function openPaths(
    row: hooks.MoveRow,
    app: { readonly id: string; readonly environmentId: string }
): Promise<void> {
    try {
        await paths.openForMove(app, row.toTargetId);
    } catch (error) {
        if (!(error instanceof paths.PathFailed)) throw error;
        console.warn(`polaris: server move ${row.id} has no private path:`, error);
        throw new MoveFailed({
            code: "private-path",
            ...(error.server ? { detail: error.server } : {})
        });
    }
}

/**
 * Whether whoever arrives while the service is stopped for its last files can wait for
 * it instead of being turned away: its server and the new one have a way between them,
 * and every edge that serves its addresses can use it. A service that is not stopped
 * needs none. One that does and cannot have it is not moved: being turned away for the
 * length of the change is never a surprise. Stopping it first is the way to move it then.
 */
async function holdsVisitors(row: hooks.MoveRow, app: MovingApp): Promise<boolean> {
    if (!row.running || row.lost || app.volumes.length === 0) return false;
    // Each of its releases has a route of its own there, which Polaris does not write.
    if (app.keepReleases && app.target.kind !== "local") return false;
    const domains = await prisma.domain.findMany({
        where: { applicationId: app.id, enabled: true, deploymentId: null },
        select: { servedBy: true, targetPort: true }
    });
    const edges = [row.fromTargetId];
    if (app.target.kind !== "local" && domains.some((one) => one.servedBy === "polaris")) {
        const here = await targetFor("local", row.ownerId);
        // Its addresses are served by the very machine it goes to.
        if (!here || here.id === row.toTargetId) return false;
        edges.push(here.id);
    }
    try {
        await paths.openFront({
            service: { kind: "application", id: app.id },
            ownerId: row.ownerId,
            toTargetId: row.toTargetId,
            edges,
            ports: [
                ...new Set([
                    deployService.containerPortOf({ ...app, domains }),
                    ...domains.map((one) => one.targetPort)
                ])
            ]
        });
        return true;
    } catch (error) {
        throw cannotWait(row, error);
    }
}

/** The move ends here, with everything still where it was. */
export function cannotWait(row: hooks.MoveRow, error: unknown): Error {
    if (!(error instanceof paths.PathFailed))
        return error instanceof Error ? error : new Error(String(error));
    console.warn(`polaris: server move ${row.id} cannot keep anybody waiting:`, error);
    return new MoveFailed({
        code: "no-wait",
        ...(error.server ? { detail: error.server } : {})
    });
}

/** How long an edge may take to read a changed route: it looks every two seconds. */
const EDGE_READS_MS = 5_000;

/**
 * Hand visitors over to the new server, where they wait until the service answers. The
 * old copy still runs, so nobody meets a closed door while the edges change over.
 */
async function handOver(row: hooks.MoveRow): Promise<void> {
    if (row.front !== "ready") return;
    try {
        await paths.answerThroughFront(
            { kind: "application", id: row.applicationId },
            row.fromTargetId,
            row.toTargetId
        );
    } catch (error) {
        if (!(error instanceof paths.PathFailed)) throw error;
        // It worked when the move began. Nothing has stopped, so nothing is lost by
        // giving up here, and the service would go down by going on.
        throw new MoveFailed({
            code: "private-path",
            ...(error.server ? { detail: error.server } : {})
        });
    }
    await prisma.serverMove.update({ where: { id: row.id }, data: { front: "on" } });
    const { hostId } = await targetRow(row.fromTargetId);
    const { unreachedHosts } = await deployService.syncAppRoutes();
    // Its edge goes on leading to the old copy, which has to stay up then.
    if (hostId && unreachedHosts.has(hostId)) throw new MoveFailed({ code: "old-server-away" });
    await sleep(EDGE_READS_MS);
}

/** Lead visitors back to the copy that never left, and drop the way there. */
async function handBack(row: hooks.MoveRow): Promise<void> {
    if (!row.front) return;
    if (row.front === "on") {
        await prisma.serverMove.update({ where: { id: row.id }, data: { front: null } });
        await deployService.syncAppRoutes();
        await sleep(EDGE_READS_MS);
    }
    await paths.closeFront(row.applicationId, row.toTargetId);
}

async function nameInput(
    row: Pick<hooks.MoveRow, "fromTargetId" | "toTargetId">,
    app: MovingApp
): Promise<names.MoveNamesInput> {
    const [from, to] = await Promise.all([endOf(row.fromTargetId), endOf(row.toTargetId)]);
    const { ownerId, orgId } = app.environment.project;
    return { applicationId: app.id, owner: { ownerId, orgId }, from, to };
}

export async function targetRow(id: string) {
    const target = await prisma.deployTarget.findUnique({
        where: { id },
        include: { host: { select: { name: true, address: true } } }
    });
    if (!target) throw new MoveFailed({ code: "missing" });
    return target;
}

async function endOf(targetId: string): Promise<names.MoveEnd> {
    const { kind, hostId, host } = await targetRow(targetId);
    return { kind, hostId, host };
}

/** Open both servers for `work`, and close them however it ends. */
export async function withBoth<T>(
    row: hooks.MoveRow,
    work: (from: RuntimePorts, to: RuntimePorts) => Promise<T>
): Promise<T> {
    const [oldTarget, newTarget] = await Promise.all([
        targetRow(row.fromTargetId),
        targetRow(row.toTargetId)
    ]);
    const from = await getPorts(oldTarget as TargetRow, row.ownerId);
    try {
        const to = await getPorts(newTarget as TargetRow, row.ownerId);
        try {
            return await work(from, to);
        } finally {
            await to.dispose().catch(() => undefined);
        }
    } finally {
        await from.dispose().catch(() => undefined);
    }
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/** The volumes whose files are on the server itself. One on a share is mounted by
 *  the new server as it is. */
function carried(app: MovingApp) {
    return app.volumes.filter((volume) => volume.kind !== "nas");
}

function projectOf(app: MovingApp): string {
    return serviceRef(app.environment.project.slug, app.slug, app.id).project;
}

function readCopied(row: { copied: string }): Record<string, number> {
    try {
        const parsed: unknown = JSON.parse(row.copied);
        return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
    } catch {
        return {};
    }
}

/** What of a service is on its server, and where each piece goes on the other. */
export interface Cargo {
    /** The compose project it runs as on the new server. */
    readonly project: string;
    /** Its files are only good on the kind of processor that wrote them. */
    readonly sameProcessor?: boolean;
    readonly volumes: readonly {
        readonly id: string;
        readonly from: ReturnType<typeof volumeMountSource>;
        readonly to: ReturnType<typeof volumeMountSource>;
    }[];
}

/** The volumes of a service, by the names each server has for them. */
async function cargoOf(row: hooks.MoveRow, app: MovingApp, from: RuntimePorts): Promise<Cargo> {
    const volumes = carried(app);
    const serving = { ...app, currentDeploymentId: row.fromDeploymentId };
    const inspect = await from.inspect((await currentReleaseRef(serving)).name);
    const oldVolumes = volumes.map((volume) => {
        const { kind, source } = volumeMountSource(volume);
        if (kind !== "volume") return { kind, source };
        // Read off the container: a service that changed over between releases
        // mounts its volume under the project that first made it.
        const name = volumeAt(inspect, volume.mountPath);
        if (!name) throw new MoveFailed({ code: "volume-missing", detail: volume.name });
        return { kind, source: name };
    });
    return {
        project: projectOf(app),
        volumes: volumes.map((volume, index) => ({
            id: volume.id,
            from: oldVolumes[index]!,
            to: volumeMountSource(volume)
        }))
    };
}

/** Start the two waiting containers and hand their sides over, volume by volume. */
async function withHelpers<T>(
    row: hooks.MoveRow,
    cargo: Cargo,
    from: RuntimePorts,
    to: RuntimePorts,
    work: (sides: { id: string; from: copy.CopySide; to: copy.CopySide }[]) => Promise<T>
): Promise<T> {
    const { volumes } = cargo;
    const fromHelper = plan.helperSpec({
        moveId: row.id,
        side: "from",
        project: plan.helperName(row.id, "from"),
        volumes: volumes.map((volume) => volume.from)
    });
    const toHelper = plan.helperSpec({
        moveId: row.id,
        side: "to",
        project: cargo.project,
        volumes: volumes.map((volume) => volume.to)
    });
    try {
        await Promise.all([from.composeUp(fromHelper), to.composeUp(toHelper)]);
        if (cargo.sameProcessor) await sameProcessor(row, from, to);
        return await work(
            volumes.map((volume, index) => ({
                id: volume.id,
                from: {
                    ports: from,
                    container: plan.helperName(row.id, "from"),
                    root: plan.mountRoot("from", index)
                },
                to: {
                    ports: to,
                    container: plan.helperName(row.id, "to"),
                    root: plan.mountRoot("to", index)
                }
            }))
        );
    } finally {
        await Promise.all([
            from.composeDown(fromHelper.project).catch(() => undefined),
            to.composeDown(toHelper.project).catch(() => undefined)
        ]);
    }
}

async function sameProcessor(
    row: hooks.MoveRow,
    from: RuntimePorts,
    to: RuntimePorts
): Promise<void> {
    const kind = async (ports: RuntimePorts, side: plan.HelperSide) => {
        const said = await ports.runIn(plan.helperName(row.id, side), ["uname", "-m"]);
        if (said.code !== 0) throw new MoveFailed({ code: "copy", detail: said.output.slice(0, 300) });
        return said.output.trim();
    };
    const [old, next] = await Promise.all([kind(from, "from"), kind(to, "to")]);
    if (old !== next) throw new MoveFailed({ code: "other-processor" });
}

/** Carry the files while the service runs, as many times as it pays. */
async function copyLive(held: Held, row: hooks.MoveRow, app: MovingApp): Promise<void> {
    if (carried(app).length === 0) return;
    await copyRunning(held, row, (from) => cargoOf(row, app, from));
}

export async function copyRunning(
    held: Held,
    row: hooks.MoveRow,
    cargo: (from: RuntimePorts) => Promise<Cargo>
): Promise<void> {
    const copied = readCopied(row);
    let done = 0;
    let known = 0;
    await withBoth(row, async (from, to) =>
        withHelpers(row, await cargo(from), from, to, async (sides) => {
            for (const side of sides) {
                let before: number | null = null;
                for (let passes = 1; ; passes += 1) {
                    const base = done;
                    const result = await copy.copyPass(side.from, side.to, {
                        since: copied[side.id] ?? 0,
                        strict: false,
                        onProgress: async (sent, total) => {
                            done = base + sent;
                            known = Math.max(known, base + total);
                            await save(held, {
                                copiedBytes: BigInt(done),
                                totalBytes: BigInt(known)
                            });
                        }
                    });
                    copied[side.id] = result.since;
                    await save(held, { copied: JSON.stringify(copied) });
                    if (!plan.anotherPass({ passes, sentBytes: result.sentBytes, before })) break;
                    before = result.sentBytes;
                }
            }
        })
    );
}

/** Let the records' old lifetime run out before the service is stopped, so nobody
 *  is sent to the stopped copy for longer than the new lifetime. */
async function waitForNames(held: Held, row: hooks.MoveRow): Promise<void> {
    const until = row.createdAt.getTime() + names.lowerWaitMs(plan.readNames(row.names));
    while (Date.now() < until) {
        await sleep(Math.min(HEARTBEAT_MS, until - Date.now()));
        await save(held, {});
    }
}

/** Stop every running copy on the old server, writing down which first. */
async function stopOld(row: hooks.MoveRow, app: MovingApp, from: RuntimePorts): Promise<void> {
    const project = projectOf(app);
    const running = (await from.releaseContainers?.()) ?? [];
    const serving = { ...app, currentDeploymentId: row.fromDeploymentId };
    const found = running
        .filter((one) => one.running && releaseBase(one.project) === project)
        .map((one) => one.name);
    await stopThere(
        row,
        from,
        found.length > 0 ? found : [(await currentReleaseRef(serving)).name]
    );
}

/** Stop these on the old server, and see that they did. */
export async function stopThere(
    row: hooks.MoveRow,
    from: RuntimePorts,
    stopped: readonly string[],
    /** How long it may take to finish writing before it is killed. */
    graceSeconds?: number
): Promise<void> {
    await prisma.serverMove.update({
        where: { id: row.id },
        data: { stopped: JSON.stringify(stopped), stoppedAt: new Date() }
    });
    hooks.holdMoving(row.id, row.applicationId);
    for (const name of stopped) await stopAndSee(from, name, graceSeconds);
}

/** Stop a container and see that it did. */
export async function stopAndSee(
    ports: RuntimePorts,
    name: string,
    graceSeconds?: number
): Promise<void> {
    await ports.container(name, "stop", graceSeconds).catch(() => undefined);
    // A stop that takes long outlives the request that asked for it.
    const deadline = Date.now() + (graceSeconds ?? 0) * 1000;
    for (;;) {
        const { status } = parseContainerState(await ports.inspect(name).catch(() => null));
        if (status !== "running" && status !== "restarting") return;
        if (Date.now() >= deadline) throw new MoveFailed({ code: "still-running", detail: name });
        await sleep(1_000);
    }
}

/** The last copy, with nothing writing any more. */
async function copyStopped(row: hooks.MoveRow, app: MovingApp): Promise<void> {
    if (row.running) await handOver(row);
    await withBoth(row, async (from, to) => {
        if (row.running) await stopOld(row, app, from);
        if (carried(app).length > 0)
            await bringLast(row, await cargoOf(row, app, from), from, to);
    });
}

/** What changed since the live copy, and the check that both servers hold the same. */
export async function bringLast(
    row: hooks.MoveRow,
    cargo: Cargo,
    from: RuntimePorts,
    to: RuntimePorts
): Promise<void> {
    const copied = readCopied(row);
    await withHelpers(row, cargo, from, to, async (sides) => {
        for (const side of sides) await copy.finalCopy(side.from, side.to, copied[side.id] ?? 0);
    });
}

// ---------------------------------------------------------------------------
// Starting on the new server
// ---------------------------------------------------------------------------

/** The release the old server is running, and its image when it kept one. */
async function leaving(row: hooks.MoveRow) {
    const live = row.fromDeploymentId
        ? await prisma.deployment.findUnique({
              where: { id: row.fromDeploymentId },
              select: {
                  id: true,
                  imageTag: true,
                  imageKept: true,
                  commitSha: true,
                  commitMessage: true,
                  authorName: true,
                  authorAvatarUrl: true
              }
          })
        : null;
    const kept = live?.imageKept && live.imageTag && isReleaseImage(live.imageTag);
    return { live, image: kept ? live.imageTag : null };
}

async function releaseOnNew(held: Held, row: hooks.MoveRow, app: MovingApp): Promise<"next" | "wait"> {
    // Stopped by somebody while its files were being copied: it moves stopped.
    if (row.running && !row.deploymentId && app.desiredState === "stopped") {
        await save(held, { running: false });
        return "next";
    }
    if (!row.running) {
        await copyStopped(row, app);
        await prisma.application.update({
            where: { id: app.id },
            data: { targetId: row.toTargetId, currentDeploymentId: null }
        });
        await prisma.volume.updateMany({
            where: { applicationId: app.id },
            data: { targetId: row.toTargetId }
        });
        await hooks.markOldReleases(app.id, null);
        await save(held, { state: "settling", switchedAt: new Date() });
        return "next";
    }
    let deploymentId = row.deploymentId;
    if (!deploymentId) {
        const { live, image } = await leaving(row);
        // A backup server has the image already. Otherwise it is carried there, and
        // where it cannot be - it was not kept, or its server is gone - the release
        // is made the ordinary way.
        const [oldServer, newServer] = await Promise.all([
            targetRow(row.fromTargetId),
            targetRow(row.toTargetId)
        ]);
        const there =
            image !== null && (await holdsImage(newServer as TargetRow, row.ownerId, image));
        const prebuilt =
            image && !there && !row.lost
                ? await stageImage(oldServer as TargetRow, row.ownerId, image)
                : null;
        await save(held, {});
        try {
            deploymentId = await deployService.deployApplication(
                app.id,
                row.ownerId,
                row.actorId,
                {
                    trigger: "move",
                    onto: row.toTargetId,
                    ...(live?.commitSha ? { commitSha: live.commitSha } : {}),
                    ...(live?.commitMessage ? { commitMessage: live.commitMessage } : {}),
                    ...(live?.authorName ? { authorName: live.authorName } : {}),
                    ...(prebuilt ? { prebuilt } : {})
                },
                live && image && there
                    ? {
                          kind: "move",
                          deploymentId: live.id,
                          imageTag: image,
                          commitSha: live.commitSha,
                          commitMessage: live.commitMessage,
                          authorName: live.authorName,
                          authorAvatarUrl: live.authorAvatarUrl
                      }
                    : undefined
            );
        } catch (error) {
            if (prebuilt) await rm(prebuilt.archive, { force: true }).catch(() => undefined);
            throw new MoveFailed({ code: "release", detail: words(error) });
        }
        await save(held, { deploymentId });
    }
    for (let up = 0; ; ) {
        const [deployment, now] = await Promise.all([
            prisma.deployment.findUnique({
                where: { id: deploymentId },
                select: { status: true, error: true }
            }),
            prisma.serverMove.findUnique({ where: { id: row.id }, select: { state: true } })
        ]);
        // `takeOver` moved it on as it switched the service.
        if (now?.state === "settling") return "next";
        const status = deployment?.status;
        // It runs but never took over: what should have switched the service failed.
        if (status === "running") up += 1;
        if (
            !status ||
            !["queued", "deploying", "running"].includes(status) ||
            up > TAKE_OVER_POLLS
        )
            throw new MoveFailed({
                code: "release",
                ...(deployment?.error ? { detail: deployment.error.slice(0, 300) } : {})
            });
        await sleep(POLL_MS);
        await save(held, {});
    }
}

function words(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

/**
 * The deploy of the new copy, stopped at the last moment before its containers
 * start: the image is on the new server by then, so what the service is stopped for
 * is the last of its files and its own start, and nothing else. A service with no
 * volume is not stopped at all.
 */
export async function bringLastFilesFirst(
    row: hooks.MoveRow,
    deployPlan: AppDeployPlan,
    ctx: RuntimeContext
): Promise<RuntimeContext> {
    const app = await prisma.application.findUnique({
        where: { id: row.applicationId },
        include: APP
    });
    if (!app || app.volumes.length === 0) return ctx;
    const { ports } = ctx;
    let moved = false;
    const composeUp: RuntimePorts["composeUp"] = async (spec, onOutput) => {
        if (!moved && spec.project === deployPlan.ref.project) {
            moved = true;
            ctx.log(Buffer.from("==> Stopping the copy on the old server to bring its last files\n"));
            try {
                // Read again: a move given up meanwhile has its old copy back, which
                // must not be stopped a second time.
                const now = await prisma.serverMove.findFirst({
                    where: { id: row.id, state: "releasing" }
                });
                if (!now) throw new MoveFailed({ code: "unexpected" });
                await copyStopped(now, app);
            } catch (error) {
                const problem =
                    error instanceof MoveFailed || error instanceof copy.CopyFailed
                        ? error.problem
                        : ({ code: "unexpected" } as const);
                await prisma.serverMove.update({
                    where: { id: row.id },
                    data: { error: JSON.stringify(problem) }
                });
                throw error;
            }
            ctx.log(Buffer.from("==> Every file is on the new server; starting it there\n"));
        }
        return ports.composeUp(spec, onOutput);
    };
    return {
        ...ctx,
        ports: new Proxy(ports, {
            get: (target, key) => {
                if (key === "composeUp") return composeUp;
                const value: unknown = Reflect.get(target, key, target);
                return typeof value === "function" ? value.bind(target) : value;
            }
        })
    };
}

// ---------------------------------------------------------------------------
// Afterwards
// ---------------------------------------------------------------------------

/** Put the service back the way it was found: what was started on the new server
 *  goes, what was stopped on the old one starts. The old one first - it is the one
 *  somebody is waiting for. */
async function rollBack(row: hooks.MoveRow, app: MovingApp): Promise<void> {
    await startOldAgain(row);
    await handBack(row).catch((error: unknown) =>
        console.warn("polaris: the way a move handed visitors over was left there:", error)
    );
    // Only while the service is still the old one: past that, the new project is it.
    if (app.targetId !== row.fromTargetId) return;
    const { ownerId, orgId } = app.environment.project;
    await names.restoreLifetimes(plan.readNames(row.names), { ownerId, orgId });
    await deployService
        .stopApplicationOnTarget(app.id, row.ownerId, row.toTargetId)
        .catch((error: unknown) =>
            console.warn("polaris: what a move started on the new server was left there:", error)
        );
}

/** Start what was stopped on the old server. */
export async function startOldAgain(row: hooks.MoveRow): Promise<void> {
    if (!row.stopped) return;
    const from = await getPorts((await targetRow(row.fromTargetId)) as TargetRow, row.ownerId);
    try {
        const parsed: unknown = JSON.parse(row.stopped);
        for (const name of Array.isArray(parsed) ? parsed : [])
            if (typeof name === "string") await from.container(name, "start");
        await from.composeDown(plan.helperName(row.id, "from")).catch(() => undefined);
    } finally {
        await from.dispose().catch(() => undefined);
    }
}

/** Take down the copy the old server still runs. Its volumes stay. */
async function stopLeft(row: hooks.MoveRow): Promise<void> {
    await deployService.stopApplicationOnTarget(row.applicationId, row.ownerId, row.fromTargetId);
}

async function settle(held: Held, row: hooks.MoveRow, app: MovingApp): Promise<"next" | "wait"> {
    const switchedAt = row.switchedAt ?? row.updatedAt;
    const input = await nameInput(row, app);
    // Side by side, and neither held up by the other: visitors are sent to the new copy
    // even while a server with somebody who calls it by name is away.
    const [moved, answered] = await Promise.all([
        names.moveNames(plan.readNames(row.names), input),
        paths.answerAfterMove(app, row.toTargetId).then(
            () => null,
            (error: unknown) => ({ error })
        )
    ]);
    await save(held, { names: JSON.stringify(moved.names) });
    if (moved.added) await deployService.syncAppRoutes().catch(() => undefined);
    if (!row.finishedAt && !plan.canRetire(moved.names, switchedAt, new Date())) return "wait";
    // Not before those who call it by name reach the new one.
    if (answered) throw answered.error;
    await stopLeft(row);
    await names.dropReplaced(app.id, moved.names);
    await names.restoreLifetimes(moved.names, input.owner);
    await save(held, { state: "finished", openKey: null, finishedAt: new Date() });
    await deployService.syncAppRoutes().catch(() => undefined);
    const { refreshFileAccess } = await import("@/lib/deploy/file-access");
    await refreshFileAccess(app.id, row.ownerId);
    return "next";
}

/** Take the old copy down now instead of waiting for DNS. */
export async function finishServerMove(applicationId: string, ownerId: string): Promise<boolean> {
    const written = await prisma.serverMove.updateMany({
        where: { openKey: applicationId, ownerId, state: "settling" },
        // Set early, it is what tells the worker not to wait.
        data: { finishedAt: new Date() }
    });
    if (written.count === 0) return false;
    const row = await prisma.serverMove.findUnique({
        where: { openKey: applicationId },
        select: { id: true }
    });
    if (row) kick(row.id);
    return true;
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------

export interface ServerMoveView {
    readonly state: plan.ServerMoveState;
    /** Empty for the server Polaris runs on, which the screen names itself. */
    readonly from: string;
    readonly to: string;
    readonly copiedBytes: number | null;
    readonly totalBytes: number | null;
    /** The service is stopped right now for the last of its files. */
    readonly stopped: boolean;
    /** Whoever visits it meanwhile waits for it, rather than finding it down. */
    readonly holds: boolean;
    /** The addresses somebody has to change themselves, and what to. */
    readonly manual: { readonly hostname: string; readonly to: string | null }[];
    /** Free addresses that stop answering once the old copy goes. */
    readonly replaced: string[];
    readonly problem: plan.MoveProblem | null;
    readonly finishedAt: string | null;
}

/** The latest move of a service, for its settings. */
export async function serverMoveView(
    applicationId: string,
    ownerId: string
): Promise<ServerMoveView | null> {
    const row = await prisma.serverMove.findFirst({
        where: { applicationId, ownerId },
        orderBy: { createdAt: "desc" }
    });
    if (!row) return null;
    const state = plan.readState(row.state);
    const found = plan.readNames(row.names);
    return {
        state,
        from: row.fromLabel,
        to: row.toLabel,
        copiedBytes: row.copiedBytes === null ? null : Number(row.copiedBytes),
        totalBytes: row.totalBytes === null ? null : Number(row.totalBytes),
        stopped: state === "releasing" && row.stoppedAt !== null,
        holds: row.front !== null,
        manual: found
            .filter((name) => (name.how === "manual" || name.how === "cloudflare") && !name.movedAt)
            .filter((name) => name.how === "manual" || state === "settling")
            .map(({ hostname, to }) => ({ hostname, to })),
        replaced: found.filter((name) => name.how === "replaced").map((name) => name.hostname),
        problem: plan.readProblem(row.error),
        finishedAt: row.finishedAt?.toISOString() ?? null
    };
}
