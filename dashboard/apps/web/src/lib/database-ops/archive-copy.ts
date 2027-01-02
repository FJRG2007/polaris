/**
 * The log archive of a PostgreSQL instance, kept on another machine too.
 *
 * `pitr.ts` keeps the archive beside the instance, which is what a mistake needs and
 * nothing a dead server leaves. So every few minutes what was archived since the last
 * time is copied away: first the log, a file per run of segments, then any base backup
 * not copied yet. While the place they go to cannot be reached the segments wait in
 * the archive, and the next pass that reaches it takes them all.
 *
 * A recovery from the copy needs nothing from the original: the new instance starts on
 * whichever server was picked, waits, is sent the base backup and the log, and replays
 * them (`pitrRecoveryCommand`).
 *
 * Server-only.
 */

import * as ops from "./ops";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { RuntimePorts } from "@polaris/deploy";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import { usableNas } from "@/lib/backups/default-protection";
import { sealingKey } from "@/lib/backups/keyring";
import { openSealed } from "@/lib/backups/sealed-copies";
import { ensureDefaultDestinations } from "@/lib/backups/service";
import { keyringFileKey, newHeader, sealedSize, sealStream } from "@/lib/backups/sealing";
import { candidatesOf, destinationFor } from "@/lib/backups/own-protection";
import { ARCHIVE_PLACE, dropArchiveCopies } from "./archive-copy-drop";
import { openDestination, type DestinationHandle } from "@/lib/backups/destination";

/** How long the copies may be behind before somebody is told. */
const LATE_MS = 60 * 60_000;

/** The most runs of segments one pass takes from one instance, so a long queue on one
 *  does not keep the others waiting. The rest go in the next. */
const RUNS_A_PASS = 40;

const INSTANCE = {
    id: true,
    name: true,
    createdAt: true,
    archiveCopyTo: true,
    archiveCopiedAt: true,
    archiveLateAt: true,
    target: { select: { kind: true, hostId: true } },
    environment: { select: { project: { select: { ownerId: true } } } }
} as const;

interface Instance {
    readonly id: string;
    readonly name: string;
    readonly createdAt: Date;
    readonly archiveCopyTo: string | null;
    readonly archiveCopiedAt: Date | null;
    readonly archiveLateAt: Date | null;
    readonly target: { readonly kind: string; readonly hostId: string | null };
    readonly environment: { readonly project: { readonly ownerId: string } };
}

interface Place {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly connectionId: string | null;
    readonly hostId: string | null;
    readonly basePath: string;
}

/** Whether a place is the very machine the instance runs on. */
function sameMachine(place: Place, target: Instance["target"]): boolean {
    if (place.kind === "local") return target.kind === "local";
    return place.kind === "host" && place.hostId === target.hostId;
}

/**
 * Where an instance's archive is copied: the place it already goes to, else a NAS the
 * owner connected, else Polaris's own machine. Null when that would be the same disk.
 */
async function placeFor(row: Instance): Promise<Place | null> {
    const ownerId = row.environment.project.ownerId;
    if (row.archiveCopyTo) {
        const kept = await prisma.backupDestination.findFirst({
            where: { id: row.archiveCopyTo, ownerId },
            select: ARCHIVE_PLACE
        });
        if (kept && !sameMachine(kept, row.target)) return kept;
    }
    await ensureDefaultDestinations(ownerId);
    const [nas] = usableNas(await candidatesOf(ownerId));
    const place = await prisma.backupDestination.findFirst({
        where: nas
            ? { id: await destinationFor(ownerId, nas) }
            : { ownerId, kind: "local" },
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
        select: ARCHIVE_PLACE
    });
    return place && !sameMachine(place, row.target) ? place : null;
}

/** Send one file of the container to the place, sealed under the owner's backup key like
 *  every other copy, and take it back unless all of it landed. */
async function send(
    ports: RuntimePorts,
    container: string,
    from: string,
    ownerId: string,
    handle: DestinationHandle,
    path: string,
    bytes: number
): Promise<void> {
    const { id, key } = await sealingKey(ownerId);
    const header = newHeader("keyring", id);
    let read = 0;
    const counted = new Transform({
        transform(chunk: Buffer, _encoding, done) {
            read += chunk.length;
            done(null, chunk);
        }
    });
    const plain = Readable.fromWeb(
        (await ports.readFile(container, from)) as import("node:stream/web").ReadableStream
    );
    const sealed = sealStream(header, keyringFileKey(key, header));
    const whole = pipeline(plain, counted, sealed);
    // Reported by the upload that reads it; this only keeps it from going unhandled.
    whole.catch(() => undefined);
    const size = sealedSize(header, bytes);
    const landed = await handle.put(
        path,
        Readable.toWeb(sealed) as ReadableStream<Uint8Array>,
        BigInt(size)
    );
    await whole;
    if (read === bytes && landed.sizeBytes === size) return;
    await handle.remove(path).catch(() => undefined);
    throw new ops.DatabaseOperationError("The copy of the recovery history did not arrive whole.");
}

/** Copy the log archived since the last run kept there. */
async function copyLog(
    ports: RuntimePorts,
    context: ops.InstanceContext,
    place: Place,
    handle: DestinationHandle
): Promise<void> {
    for (let run = 0; run < RUNS_A_PASS; run += 1) {
        const newest = await prisma.databaseArchiveCopy.findFirst({
            where: { databaseId: context.id, kind: "log" },
            orderBy: { last: "desc" },
            select: { last: true }
        });
        const batch = core.readPitrBatch(
            await ops.runStep(ports, context.container, core.pitrCollectCommand(newest?.last ?? ""))
        );
        if (batch === "none") return;
        if (batch === "reset") {
            // Built again since: what was kept belongs to a database that is gone.
            await dropArchiveCopies(context.id, context.ownerId);
            continue;
        }
        const path = `pitr/${context.id}/log/${batch.first}-${batch.last}.tar`;
        try {
            await send(ports, context.container, core.PITR_BATCH_FILE, context.ownerId, handle, path, batch.bytes);
        } finally {
            await ports.runIn(context.container, core.pitrBatchDoneCommand()).catch(() => undefined);
        }
        await prisma.databaseArchiveCopy.create({
            data: {
                databaseId: context.id,
                destinationId: place.id,
                kind: "log",
                label: batch.first,
                last: batch.last,
                path,
                bytes: BigInt(batch.bytes)
            }
        });
    }
    // More is waiting than a pass takes: nothing is up to date yet.
    throw new StillBehind();
}

/** The log is being copied, and has not caught up. Not a failure to tell anybody about. */
class StillBehind extends Error {}

/** Copy the base backups not kept there yet. */
async function copyBases(
    ports: RuntimePorts,
    context: ops.InstanceContext,
    place: Place,
    handle: DestinationHandle
): Promise<void> {
    const [bases, copied] = await Promise.all([
        prisma.databaseBaseBackup.findMany({
            where: { databaseId: context.id },
            orderBy: { finishedAt: "desc" },
            select: { label: true }
        }),
        prisma.databaseArchiveCopy.findMany({
            where: { databaseId: context.id, kind: "base" },
            select: { label: true }
        })
    ]);
    const there = new Set(copied.map((one) => one.label));
    for (const { label } of bases.filter((base) => !there.has(base.label))) {
        const from = core.pitrBaseFile(label);
        const said = await ops.runStep(ports, context.container, {
            argv: ["sh", "-c", 'wc -c < "$1"', "polaris", from],
            describe: "Measuring the base backup"
        });
        const bytes = Number.parseInt(ops.lastLine(said), 10);
        if (!Number.isSafeInteger(bytes) || bytes <= 0)
            throw new ops.DatabaseOperationError("The base backup could not be measured.");
        const path = `pitr/${context.id}/base/${label}.tar.gz`;
        await send(ports, context.container, from, context.ownerId, handle, path, bytes);
        await prisma.databaseArchiveCopy.create({
            data: {
                databaseId: context.id,
                destinationId: place.id,
                kind: "base",
                label,
                path,
                bytes: BigInt(bytes)
            }
        });
    }
}

/** Remove what no kept base backup needs: the bases pruned beside the instance, and the
 *  runs of log that end before the oldest one left begins. */
async function pruneCopies(databaseId: string, handle: DestinationHandle): Promise<void> {
    const bases = await prisma.databaseBaseBackup.findMany({
        where: { databaseId },
        select: { label: true, historyFile: true }
    });
    const starts = bases.map((base) => base.historyFile.slice(0, 24));
    if (starts.length === 0 || starts.some((start) => !/^[0-9A-F]{24}$/.test(start))) return;
    const oldest = starts.sort()[0]!;
    const spent = await prisma.databaseArchiveCopy.findMany({
        where: {
            databaseId,
            OR: [
                { kind: "base", label: { notIn: bases.map((base) => base.label) } },
                { kind: "log", last: { lt: oldest } }
            ]
        },
        select: { id: true, path: true }
    });
    for (const one of spent) {
        await handle.remove(one.path);
        await prisma.databaseArchiveCopy.delete({ where: { id: one.id } });
    }
}

async function copyOne(
    row: Instance,
    place: Place,
    seal: (context: ops.InstanceContext) => Promise<void>,
    what: "log" | "bases"
): Promise<void> {
    const ownerId = row.environment.project.ownerId;
    const context = await ops.instanceContext(row.id, ownerId);
    // Before closing the log: a commit made after this moment is in the copy, which is
    // what lets a recovery stop exactly here on a database nobody is writing to.
    const at = new Date();
    if (what === "log") await seal(context);
    const handle = await openDestination(place, ownerId);
    try {
        await ops.withPorts(context, async (ports) => {
            if (what === "log") await copyLog(ports, context, place, handle);
            else await copyBases(ports, context, place, handle);
        });
        if (what === "log")
            await prisma.managedDatabase.update({
                where: { id: row.id },
                data: { archiveCopiedAt: at, archiveCopyTo: place.id, archiveLateAt: null }
            });
        else await pruneCopies(row.id, handle);
    } finally {
        await handle.dispose().catch(() => undefined);
    }
}

/** Tell the owner once when the copies have stopped arriving for too long. */
async function tellIfLate(row: Instance): Promise<void> {
    const since = row.archiveCopiedAt ?? row.createdAt;
    if (row.archiveLateAt || Date.now() - since.getTime() < LATE_MS) return;
    const ownerId = row.environment.project.ownerId;
    const t = await wordsFor(ownerId, "notices");
    await notify({
        userId: ownerId,
        event: "backups.historyLate",
        title: t("archiveLate.title", { name: row.name }),
        body: t("archiveLate.body"),
        href: "/apps/deploy"
    });
    await prisma.managedDatabase.update({
        where: { id: row.id },
        data: { archiveLateAt: new Date() }
    });
}

/**
 * One pass over every archiving instance. The log of all of them goes first: it is
 * small and it is what is lost if a server dies now, where a base backup can take an
 * hour and the one before it still serves.
 */
export async function copyArchives(
    seal: (context: ops.InstanceContext) => Promise<void>
): Promise<{ instances: number; failed: number }> {
    const rows = await prisma.managedDatabase.findMany({
        where: {
            engine: "postgres",
            pitr: true,
            parentId: null,
            binnedAt: null,
            upgradeState: { not: "running" },
            // Nothing to keep a log for until the first one is taken.
            baseBackups: { some: {} }
        },
        select: INSTANCE
    });
    let failed = 0;
    const places = new Map<string, Place>();
    for (const what of ["log", "bases"] as const)
        for (const row of rows) {
            try {
                const place = places.get(row.id) ?? (await placeFor(row));
                if (!place) continue;
                places.set(row.id, place);
                await copyOne(row, place, seal, what);
            } catch (error) {
                if (error instanceof StillBehind) continue;
                failed += 1;
                console.error(`polaris: the recovery history of ${row.id} was not copied:`, error);
                if (what === "log")
                    await tellIfLate(row).catch((caught) =>
                        console.error("polaris: nobody could be told a history is late:", caught)
                    );
            }
        }
    return { instances: rows.length, failed };
}

/** The bases kept away from the server whose log is kept there too, and up to when. */
export async function copiedWindow(databaseId: string) {
    const row = await prisma.managedDatabase.findUnique({
        where: { id: databaseId },
        select: { archiveCopiedAt: true, archiveCopyTo: true, archiveLateAt: true }
    });
    const until = row?.archiveCopiedAt;
    if (!row?.archiveCopyTo || !until) return null;
    const [place, copies] = await Promise.all([
        prisma.backupDestination.findUnique({
            where: { id: row.archiveCopyTo },
            select: { name: true, kind: true }
        }),
        prisma.databaseArchiveCopy.findMany({
            where: { databaseId, kind: "base" },
            select: { label: true }
        })
    ]);
    const bases = await prisma.databaseBaseBackup.findMany({
        where: {
            databaseId,
            label: { in: copies.map((one) => one.label) },
            finishedAt: { lte: until }
        },
        orderBy: { finishedAt: "asc" }
    });
    return { place, until, late: row.archiveLateAt !== null, bases };
}

/** Bring one kept file into a container. */
async function fetchInto(
    ports: RuntimePorts,
    container: string,
    ownerId: string,
    handle: DestinationHandle,
    copy: { readonly path: string; readonly bytes: bigint },
    to: string
): Promise<void> {
    if (!ports.writeFile)
        throw new ops.DatabaseOperationError(
            "This server cannot receive files yet. Update Polaris and try again."
        );
    const size = Number(copy.bytes);
    const body = openSealed(ownerId, await handle.get(copy.path));
    const arriving = Readable.fromWeb(body as import("node:stream/web").ReadableStream);
    // A place that goes away halfway ends the reading, not the writing it feeds.
    const cut = new Promise<never>((_resolve, reject) => arriving.once("error", reject));
    await Promise.race([ports.writeFile(container, to, arriving, size), cut]);
    const measured = await ports.runIn(container, ["sh", "-c", 'wc -c < "$1"', "polaris", to]);
    if (measured.code !== 0 || Number.parseInt(measured.output.trim(), 10) !== size)
        throw new ops.DatabaseOperationError("The copy did not arrive whole on the new server.");
}

/**
 * Put the kept archive into an instance waiting for it: the base backup it starts from
 * and every run of log since, then the word to begin.
 */
export async function bringArchive(
    sourceId: string,
    baseLabel: string,
    startSegment: string,
    into: ops.InstanceContext,
    onProgress: (done: number, total: number) => Promise<void>
): Promise<void> {
    const copies = await prisma.databaseArchiveCopy.findMany({
        where: {
            databaseId: sourceId,
            OR: [
                { kind: "base", label: baseLabel },
                { kind: "log", last: { gte: startSegment } }
            ]
        },
        orderBy: [{ kind: "asc" }, { last: "asc" }]
    });
    const base = copies.find((one) => one.kind === "base");
    if (!base) throw new ops.DatabaseOperationError("That base backup was not copied.");
    const total = copies.reduce((sum, one) => sum + Number(one.bytes), 0);
    const places = await prisma.backupDestination.findMany({
        where: {
            id: { in: [...new Set(copies.map((one) => one.destinationId))] },
            ownerId: into.ownerId
        },
        select: ARCHIVE_PLACE
    });
    const open = new Map<string, DestinationHandle>();
    try {
        for (const place of places) open.set(place.id, await openDestination(place, into.ownerId));
        await ops.withPorts(into, async (ports) => {
            const file = core.pitrBaseFile(baseLabel);
            await ops.runStep(ports, into.container, core.pitrPrepareCommand());
            await ops.runStep(ports, into.container, {
                argv: ["mkdir", "-p", file.slice(0, file.lastIndexOf("/"))],
                describe: "Preparing the base backup's folder"
            });
            let done = 0;
            for (const copy of copies) {
                const handle = open.get(copy.destinationId);
                if (!handle)
                    throw new ops.DatabaseOperationError("The place these copies are kept is gone.");
                const isBase = copy.kind === "base";
                await fetchInto(
                    ports,
                    into.container,
                    into.ownerId,
                    handle,
                    copy,
                    isBase ? file : core.PITR_BATCH_FILE
                );
                if (!isBase) await ops.runStep(ports, into.container, core.pitrUnpackCommand());
                done += Number(copy.bytes);
                await onProgress(done, total);
            }
            // Written by the engine's own user: what arrived belongs to root until now.
            await ops.runStep(ports, into.container, core.pitrPrepareCommand());
            await ops.runStep(ports, into.container, core.pitrArrivedCommand());
        });
    } finally {
        for (const handle of open.values()) await handle.dispose().catch(() => undefined);
    }
}
