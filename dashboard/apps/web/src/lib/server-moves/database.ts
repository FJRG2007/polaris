/**
 * A database moving to another server, carried by the same worker as a service.
 *
 * Its files are copied while it answers. Then whoever connects is sent to the new
 * server, where the connection waits; the old one stops, its last changes are brought,
 * and it starts on the new server, which takes the connections that waited. A
 * transaction that was open when the old one stopped is rolled back by the engine and
 * its client connects again; nothing that was committed is lost, because nothing is
 * written anywhere between the stop and the start.
 *
 * Until it answers on the new server the old copy is what the move goes back to, whole.
 *
 * Server-only.
 */

import * as plan from "./plan";
import * as hooks from "./hooks";
import * as live from "./follow";
import * as moves from "./service";
import { prisma } from "@polaris/db";
import { parseContainerState, shortHash } from "@polaris/deploy";
import * as paths from "@/lib/private-paths/service";
import { recordDeployAudit } from "@/lib/deploy-audit";
import { neighborsOf } from "@/lib/private-paths/find";
import { volumeAt } from "@/lib/apps/install-duplicate";
import { deployDatabaseAndWait, followerCommand } from "@/lib/database-service";
import { getPorts, type TargetRow } from "@/lib/deploy/runtime";
import { databaseDataPath, resolveTopology } from "@polaris/core";
import { instanceContext, waitReady, withPorts } from "@/lib/database-ops/ops";

/** An engine writes out what it holds in memory when it is stopped, and one that is
 *  killed before it is done can lose it. */
const STOP_GRACE_SECONDS = 300;

/** How long a new server that stopped answering is waited for before the old copy is
 *  the database again. */
const NEW_SERVER_AWAY_MS = 10 * 60_000;

type MovingDatabase = NonNullable<Awaited<ReturnType<typeof find>>>;

function find(id: string) {
    return prisma.managedDatabase.findUnique({
        where: { id },
        include: {
            target: true,
            environment: { select: { project: { select: { ownerId: true } } } }
        }
    });
}

const projectOf = (id: string) => `polaris-db-${shortHash(id, 8)}`;

// ---------------------------------------------------------------------------
// Starting one
// ---------------------------------------------------------------------------

/** Everything that would refuse a move, asked without starting it. */
async function checkDatabaseMove(input: {
    readonly databaseId: string;
    readonly ownerId: string;
    readonly serverId: string;
}): Promise<
    | Extract<moves.StartResult, { refused: unknown }>
    | { db: MovingDatabase; to: NonNullable<Awaited<ReturnType<typeof moves.targetFor>>> }
> {
    const db = await find(input.databaseId);
    if (!db || db.environment.project.ownerId !== input.ownerId || db.provider)
        return { refused: "missing" };
    if (db.parentId) return { refused: "inside" };
    const to = await moves.targetFor(input.serverId, input.ownerId);
    if (!to) return { refused: "missing" };
    if (to.id === db.targetId) return { refused: "same-server" };
    if (!db.containerName) return { db, to };
    if (db.target.runtime === "swarm" || to.runtime === "swarm") return { refused: "swarm" };
    // Several containers, each with files of its own; and one recovered to a moment
    // starts from an archive that is a folder on its server.
    if (resolveTopology(db).kind !== "single" || db.clusterMasters || db.recoveryBase)
        return { refused: "cluster" };
    const beside = await neighborsOf(db);
    if (beside.length > 0) return { refused: "neighbors", detail: beside.join(", ") };
    const [deploying, working] = await Promise.all([
        prisma.deployment.count({
            where: {
                deployableType: "database",
                deployableId: db.id,
                status: { in: ["queued", "deploying"] }
            }
        }),
        prisma.databaseOperation.count({
            where: {
                status: "running",
                database: { OR: [{ id: db.id }, { parentId: db.id }] }
            }
        })
    ]);
    if (deploying > 0) return { refused: "deploying" };
    if (working > 0) return { refused: "busy" };
    const [oldAnswers, newAnswers] = await Promise.all([
        moves.reachable(db.target as TargetRow, input.ownerId),
        moves.reachable(to as TargetRow, input.ownerId)
    ]);
    if (!newAnswers) return { refused: "new-server-away" };
    if (!oldAnswers) return { refused: "old-server-away" };
    const there = to as TargetRow;
    if (await moves.oneMachine(db.target as TargetRow, there, input.ownerId, db.containerName))
        return { refused: "same-server" };
    return { db, to };
}

/** What moving a database would be like, said before anything is touched. */
export async function databaseMoveForecast(input: {
    readonly databaseId: string;
    readonly ownerId: string;
    readonly serverId: string;
}): Promise<plan.MoveForecast> {
    const checked = await checkDatabaseMove(input);
    if ("refused" in checked) return checked;
    const { db } = checked;
    const running = db.containerName !== "" && (await isRunning(db));
    return { cut: running ? "waits" : "stopped", manual: [], replaced: [] };
}

export async function startDatabaseMove(input: {
    readonly databaseId: string;
    readonly ownerId: string;
    readonly actorId: string;
    readonly serverId: string;
}): Promise<moves.StartResult> {
    const checked = await checkDatabaseMove(input);
    if ("refused" in checked) return checked;
    const { db, to } = checked;
    if (!db.containerName) {
        await pointAt(db.id, to.id);
        return { done: true };
    }

    const running = await isRunning(db);
    const [oldServer, newServer] = await Promise.all([
        moves.targetRow(db.targetId),
        moves.targetRow(to.id)
    ]);
    let row: { id: string };
    try {
        row = await prisma.serverMove.create({
            data: {
                kind: "database",
                applicationId: db.id,
                openKey: db.id,
                ownerId: input.ownerId,
                actorId: input.actorId,
                fromTargetId: db.targetId,
                toTargetId: to.id,
                fromLabel: oldServer.host?.name ?? "",
                toLabel: newServer.host?.name ?? "",
                running
            },
            select: { id: true }
        });
    } catch {
        // One is open already: the unique key is what says so.
        return { refused: "busy" };
    }
    await recordDeployAudit({
        actorId: input.actorId,
        action: "deploy.db.move",
        targetType: "database",
        targetId: db.id,
        metadata: { from: db.targetId, to: to.id, move: row.id }
    });
    moves.kick(row.id);
    return { id: row.id };
}

async function isRunning(db: MovingDatabase): Promise<boolean> {
    const ports = await getPorts(db.target as TargetRow, db.environment.project.ownerId);
    try {
        const { status } = parseContainerState(await ports.inspect(db.containerName));
        return status === "running" || status === "restarting";
    } finally {
        await ports.dispose().catch(() => undefined);
    }
}

/** The databases inside an instance are wherever it is. */
async function pointAt(databaseId: string, targetId: string): Promise<void> {
    await prisma.managedDatabase.updateMany({
        where: { OR: [{ id: databaseId }, { parentId: databaseId }] },
        data: { targetId }
    });
}

// ---------------------------------------------------------------------------
// The worker's steps
// ---------------------------------------------------------------------------

export async function stepDatabase(
    held: moves.Held,
    row: hooks.MoveRow,
    state: plan.ServerMoveState
): Promise<"next" | "wait"> {
    const db = await find(row.applicationId);
    if (!db) {
        // Deleted or put in the bin meanwhile: its data stays, what runs goes.
        await Promise.allSettled(
            [row.fromTargetId, row.toTargetId].map((id) => takeDown(row, id))
        );
        await moves.save(held, { state: "finished", openKey: null, finishedAt: new Date() });
        hooks.releaseMoving(row.id);
        return "next";
    }
    if (state === "queued") {
        await moves.openPaths(row, db);
        const front = await holdsConnections(row, db);
        await fetchImage(row, db);
        await moves.save(held, {
            state: "copying",
            front: front ? "ready" : null,
            // Tried first wherever it exists: the wait at the end is then the same for
            // any size.
            follows: row.running && db.engine === "postgres"
        });
        return "next";
    }
    if (state === "copying") {
        if (row.follows && !(await live.follow(held, row, await followingOf(row, db)))) {
            await carryFilesInstead(held, row, db);
            return "next";
        }
        if (!row.follows) await moves.copyRunning(held, row, (from) => cargoOf(db, from));
        await moves.save(held, { state: "releasing" });
        return "next";
    }
    if (state === "releasing") {
        return change(held, row, db);
    }
    if (state === "rolling-back") {
        if (!(await goBack(row, db))) return "wait";
        await moves.save(held, { state: "failed", openKey: null, finishedAt: new Date() });
        hooks.releaseMoving(row.id);
        return "next";
    }
    return settle(held, row, db);
}

/** Whether whoever connects while it is stopped can wait at the new server. Failing
 *  here costs that wait, never the move. */
async function holdsConnections(row: hooks.MoveRow, db: MovingDatabase): Promise<boolean> {
    if (!row.running) return false;
    try {
        await paths.openFront({
            service: { kind: "database", id: db.id },
            ownerId: row.ownerId,
            toTargetId: row.toTargetId,
            edges: [row.fromTargetId],
            ports: []
        });
        return true;
    } catch (error) {
        console.warn(`polaris: database move ${row.id} cannot hold its connections:`, error);
        return false;
    }
}

/** The image is on the new server before anything stops. */
async function fetchImage(row: hooks.MoveRow, db: MovingDatabase): Promise<void> {
    const to = await getPorts((await moves.targetRow(row.toTargetId)) as TargetRow, row.ownerId);
    try {
        if (!(await to.hasImage?.(db.image))) await to.pull(db.image);
    } catch (error) {
        throw new moves.MoveFailed({ code: "release", detail: words(error) });
    } finally {
        await to.dispose().catch(() => undefined);
    }
}

/** The volume its deploy on the new server mounts, under the same project. */
const volumeThere = (db: MovingDatabase) =>
    db.volumeName || `${db.engine}-data-${shortHash(db.id, 8)}`;

async function followingOf(row: hooks.MoveRow, db: MovingDatabase): Promise<live.Following> {
    return {
        databaseId: db.id,
        image: db.image,
        project: projectOf(db.id),
        volume: volumeThere(db),
        mountPath: databaseDataPath(db.engine, db.version),
        command: followerCommand(db),
        context: await instanceContext(db.id, row.ownerId)
    };
}

/** The original goes on as it was, and its files are carried from the start. */
async function carryFilesInstead(
    held: moves.Held,
    row: hooks.MoveRow,
    db: MovingDatabase
): Promise<void> {
    // Whatever was following writes to the volume the files are about to fill.
    await takeDown(row, row.toTargetId);
    const following = await followingOf(row, db);
    await withPorts(following.context, (from) => live.stopBeingFollowed(following, from));
    await moves.save(held, {
        state: "copying",
        follows: false,
        copied: "{}",
        copiedBytes: null,
        totalBytes: null
    });
}

/** Its data, by the names each server has for it. */
async function cargoOf(
    db: MovingDatabase,
    from: Awaited<ReturnType<typeof getPorts>>
): Promise<moves.Cargo> {
    const at = databaseDataPath(db.engine, db.version);
    // Read off the container: what it mounts is what it writes to.
    const source = volumeAt(await from.inspect(db.containerName), at);
    if (!source) throw new moves.MoveFailed({ code: "volume-missing", detail: db.name });
    return {
        project: projectOf(db.id),
        sameProcessor: true,
        volumes: [
            {
                id: db.id,
                from: { kind: "volume", source },
                to: { kind: "volume", source: volumeThere(db) }
            }
        ]
    };
}

/** The moment itself. Read again after a restart of Polaris, it goes on from where it
 *  was: once the database points at the new server its files are never copied again,
 *  because what is there may already hold newer ones. */
async function change(
    held: moves.Held,
    row: hooks.MoveRow,
    db: MovingDatabase
): Promise<"next" | "wait"> {
    if (db.targetId !== row.toTargetId) {
        const following = row.follows ? await followingOf(row, db) : null;
        // Polaris went away in the seconds between stopping one and opening the other.
        // The old one is whole and starts in a moment; how far the new one got is not
        // worth finding out while nobody is answering.
        if (following && row.stoppedAt) throw new moves.MoveFailed({ code: "unexpected" });
        if (following && !(await live.isClose(row, following))) {
            await carryFilesInstead(held, row, db);
            return "next";
        }
        if (row.running) await sendAhead(row);
        await moves.withBoth(row, async (from, to) => {
            if (following) {
                const { volumes } = await cargoOf(db, from);
                await live.startReader(row, following, from, volumes[0]!.from);
                await settleDisk(row, db);
                await moves.stopThere(row, from, [db.containerName], STOP_GRACE_SECONDS);
                await live.finishFollowing(row, following, from, to, STOP_GRACE_SECONDS);
                return;
            }
            if (row.running) {
                await settleDisk(row, db);
                await moves.stopThere(row, from, [db.containerName], STOP_GRACE_SECONDS);
            }
            await moves.bringLast(row, await cargoOf(db, from), from, to);
        });
        await moves.save(held, {});
        await pointAt(db.id, row.toTargetId);
    }
    if (row.running) {
        const failure = await deployDatabaseAndWait(db.id, row.ownerId, row.actorId, {
            moving: true
        });
        // What decides is whether it answers: a deploy given up on for being slow may
        // have a database behind it that has already taken a write.
        if (failure && !(await answersThere(row, db))) {
            const to = (await moves.targetRow(row.toTargetId)) as TargetRow;
            // Out of sight is not down: it is asked again before it is given up on.
            if (!(await waitedEnough(row)) && !(await moves.reachable(to, row.ownerId))) return "wait";
            throw new moves.MoveFailed({ code: "release", detail: failure.slice(0, 300) });
        }
    }
    await moves.save(held, { state: "settling", switchedAt: new Date(), error: null });
    hooks.releaseMoving(row.id);
    return "next";
}

async function answersThere(row: hooks.MoveRow, db: MovingDatabase): Promise<boolean> {
    try {
        const context = await instanceContext(db.id, row.ownerId);
        await withPorts(context, (ports) => waitReady(ports, context));
        return true;
    } catch (error) {
        console.warn(`polaris: database move ${row.id} got no answer yet:`, words(error));
        return false;
    }
}

/** Read again: the row at hand may be from before it stopped. */
async function waitedEnough(row: hooks.MoveRow): Promise<boolean> {
    const now = await prisma.serverMove.findUnique({
        where: { id: row.id },
        select: { stoppedAt: true }
    });
    return !now?.stoppedAt || Date.now() - now.stoppedAt.getTime() > NEW_SERVER_AWAY_MS;
}

/** From here on, whoever connects by its name on the old server waits at the new one. */
async function sendAhead(row: hooks.MoveRow): Promise<void> {
    if (row.front !== "ready") return;
    try {
        await paths.answerThroughFront(
            { kind: "database", id: row.applicationId },
            row.fromTargetId,
            row.toTargetId
        );
    } catch (error) {
        if (!(error instanceof paths.PathFailed)) throw error;
        // It worked when the move began, and nothing has stopped yet.
        throw new moves.MoveFailed({
            code: "private-path",
            ...(error.server ? { detail: error.server } : {})
        });
    }
    await prisma.serverMove.update({ where: { id: row.id }, data: { front: "on" } });
}

/** Have PostgreSQL write out what it holds first, so stopping it takes a moment
 *  rather than however long that would be. Best effort: stopping does it as well. */
async function settleDisk(row: hooks.MoveRow, db: MovingDatabase): Promise<void> {
    if (db.engine !== "postgres") return;
    try {
        const context = await instanceContext(db.id, row.ownerId);
        const { username, database } = context.admin;
        await withPorts(context, (ports) =>
            ports.runIn(context.container, [
                "psql",
                "-U",
                username,
                "-d",
                database,
                "-c",
                "CHECKPOINT"
            ])
        );
    } catch (error) {
        console.warn("polaris: a database could not write out its changes first:", words(error));
    }
}

const words = (error: unknown) =>
    (error instanceof Error ? error.message : String(error)).slice(0, 300);

async function takeDown(row: hooks.MoveRow, targetId: string): Promise<void> {
    const ports = await getPorts((await moves.targetRow(targetId)) as TargetRow, row.ownerId);
    try {
        await ports.composeDown(projectOf(row.applicationId));
    } finally {
        await ports.dispose().catch(() => undefined);
    }
}

/**
 * The old copy is the database again. The new one goes first: two of them answering to
 * one name would each take half of what is written. A new server that has been away for
 * long does not keep the database down: the old one starts, and whatever the new one
 * was running is taken down when it is back. Resolves whether that is done.
 */
async function goBack(row: hooks.MoveRow, db: MovingDatabase): Promise<boolean> {
    let gone = true;
    try {
        await takeDown(row, row.toTargetId);
    } catch (error) {
        if (!(await waitedEnough(row))) throw error;
        gone = false;
    }
    await pointAt(db.id, row.fromTargetId);
    await moves.startOldAgain(row);
    if (row.front) {
        await prisma.serverMove.update({ where: { id: row.id }, data: { front: null } });
        await paths
            .closeFront(db.id, row.toTargetId)
            .catch((error: unknown) =>
                console.warn("polaris: the way a move held connections was left there:", error)
            );
    }
    if (row.follows) {
        const following = await followingOf(row, { ...db, targetId: row.fromTargetId });
        await withPorts(following.context, async (from) => {
            await waitReady(from, following.context).catch(() => undefined);
            await live.stopBeingFollowed(following, from);
        });
    }
    if (row.stopped)
        await prisma.managedDatabase.update({
            where: { id: db.id },
            data: { status: "running" }
        });
    return gone || !row.stoppedAt || plan.givesUpUndoing(row.stoppedAt, new Date());
}

/** It answers on the new server: everybody who calls it is led there, and what is left
 *  of the old copy goes. Its data stays on the old server. */
async function settle(
    held: moves.Held,
    row: hooks.MoveRow,
    db: MovingDatabase
): Promise<"next" | "wait"> {
    await paths.answerAfterMove(db, row.toTargetId);
    await takeDown(row, row.fromTargetId);
    // The version kept from an upgrade is a volume of the old server: going back to it
    // here would start an empty one.
    await prisma.managedDatabase.update({
        where: { id: db.id },
        data: { previousVolumeName: null, previousVersion: null, previousImage: null }
    });
    await moves.save(held, { state: "finished", openKey: null, finishedAt: new Date() });
    if (db.engine === "postgres" && db.pitr && row.running)
        // The recovery window is a folder on the old server; one starts here.
        void import("@/lib/database-ops/pitr")
            .then(({ restartArchive }) => restartArchive(db.id, row.ownerId))
            .catch((error: unknown) =>
                console.error("polaris: a moved database has no recovery window yet:", error)
            );
    return "next";
}
