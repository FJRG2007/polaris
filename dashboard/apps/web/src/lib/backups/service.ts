/**
 * The engine: taking a backup, replicating it, pruning what fell out of
 * retention, and answering the console's questions about all of it.
 *
 * One backup is one read of the source and N writes. The source stages an
 * artifact on local disk; every destination then streams from that file. Reading
 * a 40 GB world once and uploading it four times is the whole point - reading it
 * per destination would cost four archives of a live server, taken minutes apart
 * from a world that changed in between, and they would not be the same backup.
 *
 * A copy that fails does not fail the backup. The point becomes `partial`, the
 * copy carries its own reason, and what did land stays restorable - because the
 * alternative is a local copy being thrown away because a bucket was briefly
 * unreachable.
 */

import { formatBytes } from "@polaris/core";
import { prisma } from "@polaris/db";
import { Readable } from "node:stream";
import type { Prisma } from "@polaris/db";
import { createReadStream } from "node:fs";
import { sealArtifact } from "./sealed-copies";
import { expectedWork } from "./progress";
import { previousSize, reporterFor, type RunReporter } from "./progress-store";
import { BackupRunningError, closeAbandonedRuns, holdWork, inBootGrace, openRun } from "./runs";
import { allSources, sourceFor } from "./sources/registry";
import { createNotification } from "@/lib/notification-service";
import { REPEAT_WINDOW_MS } from "@/lib/notifications/alert-identity";
import { wordsFor } from "@/lib/notifications/notice-words";
import { SourceUnavailableError, type SourceResource, type StagedArtifact } from "./sources/types";
import {
    DestinationUnavailableError,
    isSourceLocal,
    openDestination,
    type DestinationRow
} from "./destination";
import {
    APP_RESOURCE_KIND,
    DEFAULT_LOCAL_DESTINATION,
    DEFAULT_SOURCE_LOCAL_DESTINATION,
    type ResourceKind
} from "./kinds";
import {
    backupDue,
    copiesToPrune,
    dueDateFor,
    DEFAULT_POLICY,
    expiresAt,
    readPolicy,
    type RetentionPolicy
} from "./policy";

/** What a backup run reports back. */
export interface BackupOutcome {
    readonly pointId: string;
    readonly status: "available" | "partial" | "failed";
    readonly sizeBytes: number;
    /** Destinations that refused, with the reason each gave. */
    readonly failures: readonly { readonly destination: string; readonly reason: string }[];
    readonly pruned: number;
}

/** The columns every read of a resource needs. */
export const RESOURCE_SELECT = {
    id: true,
    ownerId: true,
    kind: true,
    selector: true,
    name: true,
    config: true,
    status: true,
    planId: true
} satisfies Prisma.ProtectedResourceSelect;

/** Parse the stored config column, tolerating a row somebody hand-edited. */
function readConfig(raw: string): Record<string, unknown> {
    try {
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
    } catch {
        return {};
    }
}

export function toSourceResource(row: {
    id: string;
    ownerId: string;
    kind: string;
    selector: string;
    name: string;
    config: string;
}): SourceResource {
    // An app's kind whose app is not here still reads: its source says the app
    // is not installed, which is the reason worth recording.
    if (!APP_RESOURCE_KIND.test(row.kind)) {
        throw new SourceUnavailableError(`Polaris no longer knows how to back up a ${row.kind}`);
    }
    return {
        id: row.id,
        ownerId: row.ownerId,
        kind: row.kind,
        selector: row.selector,
        name: row.name,
        config: readConfig(row.config)
    };
}

/**
 * The destinations a resource's copies go to, in the order they are written.
 *
 * Without a plan there is still somewhere to put it: the owner's default. A
 * protected thing somebody backs up by hand should not need a schedule first.
 */
async function destinationsFor(ownerId: string, planId: string | null): Promise<DestinationRow[]> {
    if (planId) {
        const rows = await prisma.backupPlanDestination.findMany({
            where: { planId },
            orderBy: { position: "asc" },
            select: {
                destination: {
                    select: {
                        id: true,
                        name: true,
                        kind: true,
                        connectionId: true,
                        hostId: true,
                        basePath: true
                    }
                }
            }
        });
        if (rows.length > 0) return rows.map((row) => row.destination);
    }
    const fallback = await prisma.backupDestination.findFirst({
        where: { ownerId, isDefault: true },
        select: {
            id: true,
            name: true,
            kind: true,
            connectionId: true,
            hostId: true,
            basePath: true
        }
    });
    return fallback ? [fallback] : [];
}

/** The policy in force for a resource, or the default when it has no plan. */
async function policyFor(planId: string | null): Promise<RetentionPolicy> {
    if (!planId) return DEFAULT_POLICY;
    const plan = await prisma.backupPlan.findUnique({
        where: { id: planId },
        select: {
            every: true,
            keepLast: true,
            keepDays: true,
            maxBytes: true,
            notifyOnFailure: true
        }
    });
    return plan ? readPolicy(plan) : DEFAULT_POLICY;
}

/**
 * Take a backup of one protected thing.
 *
 * The job row is written first and closed last, so a run that dies mid-way is
 * visible as one that never finished rather than as one that never happened.
 */
export async function runBackup(
    resourceId: string,
    /** `pre-restore` and `pre-upgrade` are the safety copies taken before an
     *  operation that replaces a database's contents, so the history says why a
     *  copy exists that nobody asked for by hand. */
    options: {
        trigger?: "manual" | "scheduled" | "pre-restore" | "pre-upgrade";
        actorUserId?: string;
    } = {}
): Promise<BackupOutcome> {
    const row = await prisma.protectedResource.findUnique({
        where: { id: resourceId },
        select: RESOURCE_SELECT
    });
    if (!row) throw new SourceUnavailableError("That protected item no longer exists");

    const { jobId, pointId } = await openRun({
        ownerId: row.ownerId,
        resourceId: row.id,
        planId: row.planId,
        trigger: options.trigger ?? "manual",
        actorUserId: options.actorUserId ?? null
    });
    const release = holdWork([jobId, pointId]);
    const reporter = reporterFor(jobId, null);

    try {
        // Before the work as well as after it: this run counts as a failure until
        // it lands something, so one that takes the process down with it is
        // retried later and later instead of on every boot.
        await settleSchedule(row.id);
        const outcome = await produceAndReplicate(row, pointId, reporter);
        await prisma.backupJob.update({
            where: { id: jobId },
            data: {
                status: outcome.status === "failed" ? "failed" : "succeeded",
                finishedAt: new Date(),
                pointId,
                bytes: BigInt(outcome.sizeBytes),
                error: outcome.failures.length > 0 ? summarize(outcome.failures) : null
            }
        });
        await settleSchedule(row.id);
        if (outcome.status !== "available") await notifyFailure(row, outcome);
        return outcome;
    } catch (error) {
        const reason = error instanceof Error ? error.message : "The backup failed";
        reporter.step("failed");
        await reporter.flush();
        await prisma.recoveryPoint.update({
            where: { id: pointId },
            data: { status: "failed", error: reason }
        });
        await prisma.backupJob.update({
            where: { id: jobId },
            data: { status: "failed", finishedAt: new Date(), pointId, error: reason }
        });
        await prisma.protectedResource.update({
            where: { id: row.id },
            data: { lastStatus: "failed", lastError: reason }
        });
        await settleSchedule(row.id);
        await notifyFailure(row, {
            pointId,
            status: "failed",
            sizeBytes: 0,
            failures: [{ destination: "the source", reason }],
            pruned: 0
        });
        throw error;
    } finally {
        release();
    }
}

/**
 * Write the date a resource is next due, from what its history says.
 *
 * The newest copy alone is not enough: a run that landed nothing leaves it
 * exactly where it was - in the past - and the sweep takes the same resource
 * again on every pass, failing and notifying each time. The failures since that
 * copy push the date out with a growing delay. Every path that moves the date
 * goes through here, so deleting a copy or saving a plan keeps that delay.
 */
export async function settleSchedule(resourceId: string, now: Date = new Date()): Promise<void> {
    const row = await prisma.protectedResource.findUnique({
        where: { id: resourceId },
        select: { status: true, planId: true }
    });
    if (!row) return;
    const policy = await policyFor(row.planId);
    const newest = await prisma.recoveryPoint.findFirst({
        where: { resourceId, status: { in: ["available", "partial"] } },
        orderBy: { takenAt: "desc" },
        select: { takenAt: true }
    });
    // A run whose job never closed counts too: it has landed nothing yet, and
    // may be one that died.
    const failed = await prisma.backupJob.aggregate({
        where: {
            resourceId,
            type: "backup",
            status: { in: ["failed", "running"] },
            ...(newest ? { startedAt: { gt: newest.takenAt } } : {})
        },
        _count: { _all: true },
        _max: { startedAt: true, finishedAt: true }
    });
    const ended = [failed._max.startedAt, failed._max.finishedAt]
        .filter((at) => at !== null)
        .map((at) => at.getTime());
    await prisma.protectedResource.update({
        where: { id: resourceId },
        data: {
            nextDueAt: dueDateFor(row.status, policy, newest?.takenAt ?? null, now, {
                count: failed._count._all,
                last: ended.length > 0 ? new Date(Math.max(...ended)) : null
            })
        }
    });
}

/** Produce the artifact once and write it everywhere the plan says. */
async function produceAndReplicate(
    row: {
        id: string;
        ownerId: string;
        kind: string;
        selector: string;
        name: string;
        config: string;
        planId: string | null;
    },
    pointId: string,
    reporter: RunReporter
): Promise<BackupOutcome> {
    const resource = toSourceResource(row);
    const source = sourceFor(resource.kind);
    const destinations = await destinationsFor(row.ownerId, row.planId);
    if (destinations.length === 0) {
        throw new SourceUnavailableError(
            "There is nowhere to put this backup. Add a destination first."
        );
    }
    const policy = await policyFor(row.planId);
    const takenAt = new Date();
    const failures: { destination: string; reason: string }[] = [];
    let landed = 0;
    let sizeBytes = 0;
    let metadata: Record<string, unknown> = {};

    // Beside the source first, when the plan asks for it and the kind can: it is
    // the cheapest copy and the one that also becomes the artifact everything
    // else is replicated from.
    const inPlaceTargets = destinations.filter(isSourceLocal);
    const remote = destinations.filter((destination) => !isSourceLocal(destination));
    // What this run should weigh is what the last one did: the bar and the time
    // left need a total, and nothing else knows one before the copy exists.
    reporter.total(
        remote.length > 0 ? expectedWork(await previousSize(row.id), remote.length) : null
    );
    reporter.step("started");

    for (const destination of inPlaceTargets) {
        if (!source.produceInPlace) {
            failures.push({
                destination: destination.name,
                reason: `A ${resource.kind} cannot keep a copy beside itself`
            });
            continue;
        }
        try {
            const taken = await source.produceInPlace(resource);
            if (!taken) continue;
            await prisma.recoveryPointCopy.create({
                data: {
                    pointId,
                    destinationId: destination.id,
                    path: taken.path,
                    sizeBytes: BigInt(taken.sizeBytes),
                    status: "available"
                }
            });
            landed += 1;
            sizeBytes = Math.max(sizeBytes, taken.sizeBytes);
        } catch (error) {
            failures.push({ destination: destination.name, reason: reasonOf(error) });
        }
    }

    let staged: StagedArtifact | null = null;
    // What is actually written: the artifact sealed under the owner's backup key,
    // so no destination ever holds it in the clear.
    let sealed: { artifact: StagedArtifact; keyId: string } | null = null;
    if (remote.length > 0) {
        reporter.step("reading", { name: resource.name });
        staged = await source.produce(resource, { onBytes: (bytes) => reporter.bytes(bytes) });
        metadata = { ...staged.metadata, fileName: staged.fileName };
        sizeBytes = Math.max(sizeBytes, staged.sizeBytes);
        // The real size replaces the last run's: from here the total is known.
        reporter.endStage(staged.sizeBytes);
        reporter.total(staged.sizeBytes * (2 + remote.length));
        reporter.step("read", { size: formatBytes(BigInt(staged.sizeBytes)) });
    }

    try {
        if (staged) {
            reporter.step("sealing");
            sealed = await sealArtifact(staged, row.ownerId, (bytes) => reporter.bytes(bytes));
            reporter.endStage(staged.sizeBytes);
            reporter.step("sealed");
        }
        for (const destination of remote) {
            if (!sealed) break;
            const upload = sealed.artifact;
            const copy = await prisma.recoveryPointCopy.create({
                data: {
                    pointId,
                    destinationId: destination.id,
                    path: `${resource.id}/${upload.fileName}`,
                    sizeBytes: BigInt(upload.sizeBytes),
                    status: "pending",
                    sealedWith: sealed.keyId
                },
                select: { id: true, path: true }
            });
            let handle;
            try {
                reporter.step("copying", { destination: destination.name });
                handle = await openDestination(destination, row.ownerId);
                const input = createReadStream(upload.path);
                input.on("data", () => reporter.bytes(input.bytesRead));
                const body = Readable.toWeb(input) as ReadableStream<Uint8Array>;
                const written = await handle.put(copy.path, body, BigInt(upload.sizeBytes));
                reporter.endStage(upload.sizeBytes);
                reporter.step("copied", { destination: destination.name });
                await prisma.recoveryPointCopy.update({
                    where: { id: copy.id },
                    data: { status: "available", sizeBytes: BigInt(written.sizeBytes) }
                });
                landed += 1;
            } catch (error) {
                const reason = reasonOf(error);
                failures.push({ destination: destination.name, reason });
                reporter.endStage(upload.sizeBytes);
                reporter.step("copyFailed", { destination: destination.name });
                await prisma.recoveryPointCopy.update({
                    where: { id: copy.id },
                    data: { status: "failed", error: reason }
                });
                // The destination is the thing that is wrong, not the backup:
                // recording it here is what makes the console able to say which
                // one has started refusing before the next run is due.
                await prisma.backupDestination
                    .update({
                        where: { id: destination.id },
                        data: {
                            status: "unreachable",
                            lastCheckedAt: new Date(),
                            lastError: reason
                        }
                    })
                    .catch(() => undefined);
            } finally {
                await handle?.dispose().catch(() => undefined);
            }
        }
    } finally {
        await sealed?.artifact.cleanup();
        await staged?.cleanup();
    }

    const status = landed === 0 ? "failed" : failures.length > 0 ? "partial" : "available";
    await prisma.recoveryPoint.update({
        where: { id: pointId },
        data: {
            status,
            takenAt,
            sizeBytes: BigInt(sizeBytes),
            expiresAt: expiresAt(policy, takenAt),
            metadata: JSON.stringify(metadata),
            error: failures.length > 0 ? summarize(failures) : null
        }
    });

    reporter.step("pruning");
    const pruned = await pruneResource(row.id, policy);
    await refreshResourceCounters(row.id, {
        lastStatus: status === "available" ? "ok" : status,
        lastError: failures.length > 0 ? summarize(failures) : null
    });
    reporter.step(status === "failed" ? "failed" : "finished");
    await reporter.flush();

    return { pointId, status, sizeBytes, failures, pruned };
}

/** Whichever reason a failure carried, in one sentence. */
function reasonOf(error: unknown): string {
    if (error instanceof DestinationUnavailableError || error instanceof SourceUnavailableError) {
        return error.message;
    }
    return error instanceof Error ? error.message : "Unknown failure";
}

function summarize(failures: readonly { destination: string; reason: string }[]): string {
    return failures
        .map((failure) => `${failure.destination}: ${failure.reason}`)
        .join("; ")
        .slice(0, 1000);
}

/** Where a failed backup's notice opens: the resource it was protecting. */
export function backupFailureHref(resourceId: string): string {
    return `/apps/backups/${encodeURIComponent(resourceId)}`;
}

/** Tell somebody a scheduled backup did not land, when the plan asks for it. */
async function notifyFailure(
    row: { id: string; ownerId: string; name: string; planId: string | null },
    outcome: BackupOutcome
): Promise<void> {
    const policy = await policyFor(row.planId);
    if (!policy.notifyOnFailure) return;
    const t = await wordsFor(row.ownerId, "backups");
    await createNotification({
        userId: row.ownerId,
        type: "backup.failed",
        title:
            outcome.status === "failed"
                ? t("notices.failed", { name: row.name })
                : t("notices.partial", { name: row.name }),
        body: summarize(outcome.failures) || t("notices.noneAccepted"),
        // The protected thing itself, whose history shows this run - not the
        // list of everything protected.
        href: backupFailureHref(row.id),
        metadata: { resourceId: row.id, pointId: outcome.pointId },
        // A backup that did not land is worth acting on; one that landed
        // everywhere but a bucket is worth knowing about.
        level: outcome.status === "failed" ? "danger" : "warning",
        actionRequired: outcome.status === "failed",
        // One open notice per resource: a copy retried every few minutes adds
        // to its count instead of a line each time, whatever the reason says.
        dedupKey: `backup.failed:${row.id}`,
        repeat: { windowMs: REPEAT_WINDOW_MS }
    }).catch(() => undefined);
}

/**
 * Delete what has fallen out of retention, per destination.
 *
 * Per destination because they are not equivalent: a game server's own disk
 * holds days and a bucket holds a year. A copy is removed from the destination
 * before its row goes, so a failure leaves a row pointing at bytes that exist
 * rather than a bucket holding bytes nothing points at.
 */
export async function pruneResource(resourceId: string, policy: RetentionPolicy): Promise<number> {
    const copies = await prisma.recoveryPointCopy.findMany({
        where: {
            point: { resourceId, status: { not: "deleting" } },
            status: "available"
        },
        select: {
            id: true,
            path: true,
            sizeBytes: true,
            point: { select: { takenAt: true } },
            destination: {
                select: {
                    id: true,
                    name: true,
                    kind: true,
                    connectionId: true,
                    hostId: true,
                    basePath: true
                }
            }
        }
    });

    const byDestination = new Map<string, typeof copies>();
    for (const copy of copies) {
        const held = byDestination.get(copy.destination.id) ?? [];
        held.push(copy);
        byDestination.set(copy.destination.id, held);
    }

    const resource = await prisma.protectedResource.findUnique({
        where: { id: resourceId },
        select: RESOURCE_SELECT
    });
    if (!resource) return 0;

    let removed = 0;
    for (const [, held] of byDestination) {
        const doomed = copiesToPrune(
            held.map((copy) => ({
                id: copy.id,
                sizeBytes: Number(copy.sizeBytes),
                takenAt: copy.point.takenAt
            })),
            policy
        );
        if (doomed.length === 0) continue;
        const destination = held[0]?.destination;
        if (!destination) continue;

        if (isSourceLocal(destination)) {
            const source = sourceFor(toSourceResource(resource).kind);
            for (const id of doomed) {
                const copy = held.find((candidate) => candidate.id === id);
                if (!copy || !source.removeInPlace) continue;
                try {
                    await source.removeInPlace(toSourceResource(resource), copy.path);
                    await prisma.recoveryPointCopy.delete({ where: { id } });
                    removed += 1;
                } catch {
                    // Leave it recorded: a copy that could not be deleted is
                    // still there, and a row saying so is the truth.
                }
            }
            continue;
        }

        let handle;
        try {
            handle = await openDestination(destination, resource.ownerId);
            for (const id of doomed) {
                const copy = held.find((candidate) => candidate.id === id);
                if (!copy) continue;
                await handle.remove(copy.path).catch(() => undefined);
                await prisma.recoveryPointCopy.delete({ where: { id } });
                removed += 1;
            }
        } catch {
            // A destination that cannot be opened keeps its copies; they will be
            // proposed again next time.
        } finally {
            await handle?.dispose().catch(() => undefined);
        }
    }

    // A point nothing points at any more is not a backup.
    await prisma.recoveryPoint.deleteMany({
        where: {
            resourceId,
            copies: { none: {} },
            status: { notIn: ["creating", "deleting"] }
        }
    });
    return removed;
}

/** Recompute the denormalized columns the console's table sorts and filters on. */
export async function refreshResourceCounters(
    resourceId: string,
    outcome?: { lastStatus?: string | null; lastError?: string | null }
): Promise<void> {
    const points = await prisma.recoveryPoint.findMany({
        where: { resourceId, status: { in: ["available", "partial"] } },
        select: { takenAt: true, sizeBytes: true },
        orderBy: { takenAt: "desc" }
    });
    await prisma.protectedResource.update({
        where: { id: resourceId },
        data: {
            copyCount: points.length,
            sizeBytes: points.reduce((sum, point) => sum + point.sizeBytes, 0n),
            lastBackupAt: points[0]?.takenAt ?? null,
            ...(outcome?.lastStatus !== undefined ? { lastStatus: outcome.lastStatus } : {}),
            ...(outcome?.lastError !== undefined ? { lastError: outcome.lastError } : {})
        }
    });
    await settleSchedule(resourceId);
}

/**
 * How long one pass may spend taking copies before it leaves the rest for the
 * next one.
 *
 * Everything overdue comes back at once, and "everything" is the normal case the
 * first time a schedule is actually run - every plan on the instance has been
 * waiting. Archiving a world or dumping a database takes real seconds each, so a
 * pass with no ceiling is an hour of solid disk and CPU on a box somebody is
 * using. Stopping partway costs nothing: `nextDueAt` is durable, the resources
 * are taken oldest-due first, and the ones left over are simply the front of the
 * queue next time.
 */
const SWEEP_BUDGET_MS = Number(process.env.POLARIS_BACKUP_SWEEP_BUDGET_MS) || 10 * 60 * 1000;

/**
 * Take every backup that is due, for as long as one pass is allowed to run.
 *
 * Driven by `nextDueAt`, which is written whenever a resource's copies change,
 * so finding the due ones is an index lookup rather than evaluating every
 * policy. Each is guarded on its own: one server that will not answer must not
 * stop the other nine from being backed up.
 */
export async function sweepDueBackups(now: Date = new Date()): Promise<{
    taken: number;
    failed: number;
    pruned: number;
    /** Due work this pass ran out of time for. Zero on an ordinary pass. */
    left: number;
}> {
    // Repair, idempotent: a paused resource carrying a due date is stale data
    // from before the date was cleared on pause. Overdue active rows are
    // repaired by the loop below, which re-dates every one it visits.
    await prisma.protectedResource
        .updateMany({
            where: { status: { not: "active" }, nextDueAt: { not: null } },
            data: { nextDueAt: null }
        })
        .catch(() => undefined);
    await closeAbandonedRuns().catch(() => undefined);
    const due = await prisma.protectedResource.findMany({
        where: { status: "active", planId: { not: null }, nextDueAt: { lte: now } },
        select: { id: true, planId: true },
        orderBy: { nextDueAt: "asc" },
        take: 100
    });

    // Right after boot nothing overdue starts: a backup of the instance's own
    // database runs inside this process, and the first moments are when the
    // dashboard is serving everybody who was waiting on the restart.
    if (inBootGrace()) return { taken: 0, failed: 0, pruned: 0, left: due.length };

    const until = Date.now() + SWEEP_BUDGET_MS;
    let taken = 0;
    let failed = 0;
    let pruned = 0;
    let left = 0;
    for (const [index, resource] of due.entries()) {
        // Checked before the work rather than after it, so the budget bounds when
        // a pass stops starting things - it cannot cut a copy already running in
        // half, and would not want to.
        if (Date.now() >= until) {
            left = due.length - index;
            break;
        }
        const policy = await policyFor(resource.planId);
        // `nextDueAt` is a hint written when the copies last changed; the policy
        // is the authority, and it is re-read here in case somebody turned the
        // schedule off a minute ago.
        const newest = await prisma.recoveryPoint.findFirst({
            where: { resourceId: resource.id, status: { in: ["available", "partial"] } },
            orderBy: { takenAt: "desc" },
            select: { takenAt: true }
        });
        if (!backupDue(policy, newest?.takenAt ?? null, now)) {
            await refreshResourceCounters(resource.id);
            continue;
        }
        try {
            const outcome = await runBackup(resource.id, { trigger: "scheduled" });
            if (outcome.status === "failed") failed += 1;
            else taken += 1;
            pruned += outcome.pruned;
        } catch (error) {
            // Somebody's own press got there first; the next pass looks again.
            if (error instanceof BackupRunningError) continue;
            failed += 1;
            // runBackup normally settles the date itself; this covers it
            // having died before it could.
            await settleSchedule(resource.id).catch(() => undefined);
        }
    }
    return { taken, failed, pruned, left };
}

/** Everything of every kind that exists and is not protected yet. */
export async function discoverUnprotected(ownerId: string): Promise<
    {
        kind: ResourceKind;
        selector: string;
        name: string;
        context?: string;
        target: Record<string, unknown>;
    }[]
> {
    const [found, existing] = await Promise.all([
        Promise.all(allSources().map((source) => source.discover(ownerId).catch(() => []))),
        prisma.protectedResource.findMany({ where: { ownerId }, select: { selector: true } })
    ]);
    const taken = new Set(existing.map((row) => row.selector));
    return found.flat().filter((candidate) => !taken.has(candidate.selector));
}

/**
 * Create the two destinations every owner starts with.
 *
 * Idempotent, and called the first time somebody opens the console: a protected
 * thing with nowhere to put its copies is the one state this whole rebuild
 * exists to make impossible.
 */
export async function ensureDefaultDestinations(ownerId: string): Promise<void> {
    const existing = await prisma.backupDestination.count({ where: { ownerId } });
    if (existing > 0) return;
    await prisma.backupDestination.createMany({
        data: [
            {
                ownerId,
                name: DEFAULT_LOCAL_DESTINATION,
                kind: "local",
                basePath: "backups",
                isDefault: true
            },
            {
                ownerId,
                name: DEFAULT_SOURCE_LOCAL_DESTINATION,
                kind: "source-local",
                basePath: ""
            }
        ]
    });
}
