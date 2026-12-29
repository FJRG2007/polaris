/**
 * Moving what a database holds into another one, whoever runs either.
 *
 * Out of a database saved in Databases into one Polaris runs - one made for it
 * on the spot, or one already there - the other way, or between two saved ones.
 * The data travels as a copy in the engine's own format, through this machine.
 * The source is only read. What the destination held is backed up first, and if
 * that backup cannot be made nothing is replaced.
 *
 * It runs on after it is started and is followed on its row. A dashboard that
 * restarts takes the work with it: the row then says it stopped, and starting
 * again is safe because every run replaces the destination whole.
 */

import * as ops from "./ops";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { restoreDumpInto } from "./restore";
import { protectResource } from "@/lib/backups/manage";
import { managedTargetOf } from "@/lib/data/connections";
import type { StagedArtifact } from "@/lib/backups/sources/types";
import { heldWork, holdWork, inBootGrace } from "@/lib/backups/runs";
import { getOrCreateLocalTarget } from "@/lib/deploy-target-service";
import { assertNotOlder, dumpSaved, restoreSaved, sameFamily, writeRefusal } from "./saved";
import { ensureDefaultDestinations, runBackup } from "@/lib/backups/service";
import { createDatabase, deployDatabaseAndWait } from "@/lib/database-service";
import { dumpInContainer, isDumpableEngine } from "@/lib/backups/sources/databases";
import { requireDatabaseAccess, requireEnvironmentAccess } from "@/lib/deploy-project-access";

/** Where a transfer is, in the words' keys (`transfer.steps` in `databases`). */
export type TransferStep = "reading" | "creating" | "keeping" | "loading" | "done";

export interface TransferView {
    readonly id: string;
    readonly source: string;
    readonly target: string;
    readonly engine: string;
    readonly status: "running" | "succeeded" | "failed";
    readonly step: TransferStep;
    readonly doneBytes: number;
    readonly totalBytes: number | null;
    readonly error: string | null;
    /** The backup of what the destination held, to go back to. */
    readonly backupId: string | null;
    readonly startedAt: string;
    readonly finishedAt: string | null;
}

export type TransferTarget =
    | { readonly connectionId: string }
    | { readonly environmentId: string; readonly name: string };

/** One end: a database Polaris runs, or a connection to one it does not. */
type Side =
    | { kind: "managed"; id: string; ownerId: string; name: string; engine: string; version: string }
    | { kind: "saved"; id: string; name: string; engine: string; readOnly: boolean };

const STOPPED = "Polaris restarted before this finished. The source was not changed. Start it again.";

/** What an id in the list of databases stands for, when this person may move
 *  its data. Polaris's own database is neither end of a move. */
async function side(userId: string, rowId: string): Promise<Side> {
    if (rowId === "polaris")
        throw new ops.DatabaseOperationError(
            "Polaris's own database cannot be moved from here. Use Settings to export all of Polaris."
        );
    const managedId = await managedTargetOf(userId, rowId);
    if (managedId) {
        const access = await requireDatabaseAccess(managedId, userId, "databases.manage");
        const row = await ops.instanceContext(managedId, access.ownerId);
        if (row.cluster || row.topology.kind === "sharded")
            throw new ops.DatabaseOperationError(
                `${row.name} is spread over several servers, so it cannot be copied as one database.`
            );
        return {
            kind: "managed",
            id: managedId,
            ownerId: access.ownerId,
            name: row.name,
            engine: row.engine,
            version: row.version
        };
    }
    const row = await prisma.dataConnection.findFirst({
        where: { id: rowId, ownerId: userId, managedDatabaseId: null },
        select: { id: true, name: true, engine: true, readOnly: true }
    });
    if (!row) throw new ops.DatabaseOperationError("That connection is not there any more.");
    return { kind: "saved", ...row };
}

/** The newest version offered here that is not older than the source's. */
export function versionFor(engine: core.DbEngine, source: string): string | null {
    const offered = core.DB_ENGINE_INFO[engine].versions;
    // A version is offered as `8` or as `8.4`: compared as far as both say.
    const same = offered.find((version) => {
        const [mine, theirs] = [version.split("."), source.split(".")];
        const depth = Math.min(mine.length, theirs.length);
        return mine.slice(0, depth).join(".") === theirs.slice(0, depth).join(".");
    });
    if (same) return same;
    const newer = offered.filter((version) => core.compareVersions(version, source) >= 0);
    return newer.at(-1) ?? null;
}

/**
 * Start one. What can be refused before anything is read is refused here; the
 * rest runs on and says how it went on its row.
 */
export async function startTransfer(
    userId: string,
    fromId: string,
    to: TransferTarget
): Promise<{ id: string }> {
    const source = await side(userId, fromId);
    if (!isDumpableEngine(source.engine))
        throw new ops.DatabaseOperationError(`${source.name} holds nothing a copy can be made of.`);

    let target: Side | null = null;
    let place: { environmentId: string; ownerId: string; name: string } | null = null;
    if ("connectionId" in to) {
        target = await side(userId, to.connectionId);
        if (target.kind === source.kind && target.id === source.id)
            throw new ops.DatabaseOperationError("A database cannot be copied into itself.");
        if (!sameFamily(source.engine, target.engine))
            throw new ops.DatabaseOperationError(
                `${target.name} runs a different engine from ${source.name}.`
            );
        const refusal = target.kind === "saved" ? writeRefusal(target) : null;
        if (refusal) throw new ops.DatabaseOperationError(refusal);
    } else {
        const access = await requireEnvironmentAccess(to.environmentId, userId, "databases.manage");
        place = { environmentId: to.environmentId, ownerId: access.ownerId, name: to.name };
    }

    const targetKey = target ? `${target.kind}:${target.id}` : "";
    await closeStopped(userId);
    const data = {
        ownerId: userId,
        source: source.name,
        target: target?.name ?? place?.name ?? "",
        targetKey,
        engine: source.engine
    };
    const row = await prisma.$transaction(async (tx) => {
        if (target) {
            // Two pressed at once take turns here, so only one of them starts.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`transfer:${targetKey}`}, 0))`;
            const busy = await tx.databaseTransfer.findFirst({
                where: { targetKey, status: "running" },
                select: { id: true }
            });
            if (busy)
                throw new ops.DatabaseOperationError(
                    `Data is already being copied into ${target.name}. Wait for it to finish.`
                );
        }
        return tx.databaseTransfer.create({ data, select: { id: true } });
    });
    void run(row.id, userId, source, target, place).catch((error: unknown) =>
        console.error("database: a transfer could not record how it ended:", error)
    );
    return row;
}

async function run(
    id: string,
    userId: string,
    source: Side,
    target: Side | null,
    place: { environmentId: string; ownerId: string; name: string } | null
): Promise<void> {
    const release = holdWork([id]);
    const set = (data: Parameters<typeof prisma.databaseTransfer.update>[0]["data"]) =>
        prisma.databaseTransfer.update({ where: { id }, data });
    const enter = (step: TransferStep) => set({ step, doneBytes: 0n, totalBytes: null });
    const progress = async (done: number, total?: number | null) => {
        await set({
            doneBytes: BigInt(Math.max(0, Math.floor(done))),
            ...(total != null ? { totalBytes: BigInt(total) } : {})
        });
    };
    let artifact: StagedArtifact | null = null;
    try {
        // The source first: a copy that cannot be read must not leave a new
        // empty database behind, nor a backup nobody needed.
        artifact = await read(userId, source, progress);
        const version = String(artifact.metadata.version ?? "");
        const database = String(artifact.metadata.database ?? "");

        let into = target;
        if (!into) {
            await enter("creating");
            into = await create(userId, source, place!, version);
            await set({ target: into.name, targetKey: `managed:${into.id}` });
        } else {
            if (into.kind === "managed" && version)
                assertNotOlder(into.engine, version, into.version, into.name);
            await enter("keeping");
            await set({ backupId: await keep(userId, into) });
        }

        await enter("loading");
        await load(userId, into, artifact, database, progress);
        await set({ status: "succeeded", step: "done", finishedAt: new Date() });
    } catch (error) {
        const spoken = error instanceof ops.DatabaseOperationError;
        if (!spoken) console.error("database: a transfer failed:", error);
        await set({
            status: "failed",
            finishedAt: new Date(),
            error: spoken ? error.message : "Something went wrong while copying. The source was not changed."
        });
    } finally {
        release();
        await artifact?.cleanup();
    }
}

async function read(
    userId: string,
    source: Side,
    progress: (done: number, total?: number | null) => Promise<void>
): Promise<StagedArtifact> {
    if (source.kind === "saved") return dumpSaved(userId, source.id, { progress });
    const from = await ops.instanceContext(source.id, source.ownerId);
    if (!isDumpableEngine(from.engine))
        throw new ops.DatabaseOperationError(`${source.name} holds nothing a copy can be made of.`);
    const artifact = await dumpInContainer({
        ownerId: source.ownerId,
        targetId: from.target.id,
        container: from.container,
        engine: from.engine,
        database: from.own.database,
        username: from.own.username,
        password: from.own.password,
        authDatabase: from.hosted ? from.own.database : "admin",
        label: from.slug,
        ...(from.mongoSeeds ? { mongoSeeds: from.mongoSeeds } : {})
    }).catch((error: unknown) => {
        console.error("database: a transfer could not read its source:", error);
        throw new ops.DatabaseOperationError(`${source.name} could not be copied out.`);
    });
    return { ...artifact, metadata: { ...artifact.metadata, version: from.version } };
}

/** A new database of the source's engine and version, up and answering. */
async function create(
    userId: string,
    source: Side,
    place: { environmentId: string; ownerId: string; name: string },
    version: string
): Promise<Side> {
    const engine = source.engine as core.DbEngine;
    const chosen = versionFor(engine, version);
    if (!chosen)
        throw new ops.DatabaseOperationError(
            `${source.name} runs version ${version}, which is newer than any Polaris offers yet. Nothing was created.`
        );
    const target = await getOrCreateLocalTarget(place.ownerId);
    const made = await createDatabase(place.ownerId, {
        environmentId: place.environmentId,
        name: place.name,
        engine,
        version: chosen,
        targetId: target.id
    } as Parameters<typeof createDatabase>[1]).catch((error: unknown) => {
        // These are written for whoever is creating one: a name already taken,
        // an environment that is full.
        throw new ops.DatabaseOperationError(
            error instanceof Error && !error.name.startsWith("Prisma")
                ? error.message
                : "The new database could not be created."
        );
    });
    const failed = await deployDatabaseAndWait(made.id, place.ownerId, userId);
    if (failed) {
        console.error("database: a transfer's new database did not start:", failed);
        throw new ops.DatabaseOperationError(
            `${place.name} was created but did not start. Open it in Deploy to see why, then copy the data into it.`
        );
    }
    return {
        kind: "managed",
        id: made.id,
        ownerId: place.ownerId,
        name: place.name,
        engine,
        version: chosen
    };
}

/** Back up what the destination holds. Protected without a plan when it was not
 *  yet, so the backup is listed in Backups and can be put back from there. */
async function keep(userId: string, target: Side): Promise<string> {
    const ownerId = target.kind === "managed" ? target.ownerId : userId;
    const selector =
        target.kind === "managed" ? `managed-database:${target.id}` : `external-database:${target.id}`;
    const failed = new ops.DatabaseOperationError(
        `What ${target.name} holds now could not be backed up, so nothing was replaced.`
    );
    try {
        await ensureDefaultDestinations(ownerId);
        const resource =
            (await prisma.protectedResource.findUnique({
                where: { ownerId_selector: { ownerId, selector } },
                select: { id: true }
            })) ??
            (await protectResource(ownerId, {
                target:
                    target.kind === "managed"
                        ? { kind: "managed-database", databaseId: target.id }
                        : { kind: "external-database", connectionId: target.id }
            }));
        const copy = await runBackup(resource.id, { trigger: "pre-restore", actorUserId: userId });
        if (copy.status === "failed") throw failed;
        return resource.id;
    } catch (error) {
        if (error !== failed) console.error("database: a transfer's backup failed:", error);
        throw failed;
    }
}

async function load(
    userId: string,
    target: Side,
    artifact: StagedArtifact,
    database: string,
    progress: (done: number, total?: number | null) => Promise<void>
): Promise<void> {
    if (target.kind === "saved") {
        await restoreSaved(
            userId,
            target.id,
            {
                path: artifact.path,
                engine: String(artifact.metadata.engine ?? target.engine),
                version: String(artifact.metadata.version ?? ""),
                database
            },
            { progress }
        );
        return;
    }
    const into = await ops.instanceContext(target.id, target.ownerId);
    const operation = await ops.startOperation(target.id, "copy", userId);
    try {
        await restoreDumpInto(
            into,
            { local: artifact.path },
            {
                operation: {
                    ...operation,
                    progress: async (done, total) => {
                        await Promise.all([operation.progress(done, total), progress(done, total)]);
                    }
                },
                ...(database ? { sourceDatabase: database } : {})
            }
        );
        await operation.succeed();
    } catch (error) {
        throw new ops.DatabaseOperationError(await operation.fail(error));
    }
}

/** Close what an earlier process left running. Not in the first minutes after a
 *  start: during an update the process that holds it is still there. */
async function closeStopped(userId: string): Promise<void> {
    const oldest = new Date(Date.now() - 24 * 3_600_000);
    const booted = new Date(Date.now() - process.uptime() * 1000);
    await prisma.databaseTransfer.updateMany({
        where: {
            ownerId: userId,
            status: "running",
            id: { notIn: heldWork() },
            startedAt: { lt: inBootGrace() ? oldest : booted }
        },
        data: { status: "failed", error: STOPPED, finishedAt: new Date() }
    });
}

/** This person's latest, newest first. */
export async function listTransfers(userId: string): Promise<TransferView[]> {
    await closeStopped(userId);
    const rows = await prisma.databaseTransfer.findMany({
        where: { ownerId: userId },
        orderBy: { startedAt: "desc" },
        take: 10
    });
    return rows.map((row) => ({
        id: row.id,
        source: row.source,
        target: row.target,
        engine: row.engine,
        status: row.status as TransferView["status"],
        step: row.step as TransferStep,
        doneBytes: Number(row.doneBytes),
        totalBytes: row.totalBytes === null ? null : Number(row.totalBytes),
        error: row.error,
        backupId: row.backupId,
        startedAt: row.startedAt.toISOString(),
        finishedAt: row.finishedAt?.toISOString() ?? null
    }));
}
