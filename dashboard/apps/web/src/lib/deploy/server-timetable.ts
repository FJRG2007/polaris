/**
 * Scheduled jobs of the services on other servers, run by those servers.
 *
 * A job run from here stops the day this machine has no power or no connection, which
 * is the day nobody is looking. So the guard each server already runs keeps its
 * timetable and runs it (`crates/polaris-hostd/src/timetable.rs`); this hands it over,
 * and collects what each run printed when the server can be reached.
 *
 * A job has one owner at a time, kept on its row: nobody (Polaris runs it, see
 * `service-cron.ts`) or a server. It passes to a server in the same write that would
 * have claimed its next firing here, so that firing is run by one of the two and never
 * by both. A server that cannot be reached afterwards still has it, and goes on.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as crons from "./service-cron";
import { createHash } from "node:crypto";
import { serviceRef, servingReleases } from "./releases";
import { inBatches } from "@/lib/chat/bounded";
import { askServerGuard } from "@/lib/overload-guard/server-guard";

/** Servers asked at once, so one that hangs does not hold up the rest. */
const SERVER_LANES = 6;
/** Collections from one server in a pass, a megabyte each. */
const COLLECTIONS = 20;

const runSchema = z.object({
    id: z.string().min(1).max(128),
    job: z.string().uuid(),
    trigger: z.enum(["schedule", "retry"]),
    attempt: z.number().int().min(1).max(100),
    status: z.enum(["running", "succeeded", "failed", "timed_out", "skipped"]),
    exitCode: z.number().int().min(-2_147_483_648).max(2_147_483_647).nullable(),
    reason: z.string().max(32).nullable(),
    output: z.string().transform((text) => text.slice(-crons.CRON_OUTPUT_LIMIT)),
    startedAt: z.number().int().min(0).max(4_102_444_800),
    finishedAt: z.number().int().min(0).max(4_102_444_800).nullable(),
    retrying: z.boolean()
});
export type ServerRun = z.infer<typeof runSchema>;

const heldSchema = z.object({
    stamp: z.string(),
    more: z.boolean(),
    runs: z.array(runSchema)
});

const owned = {
    select: {
        id: true,
        schedule: true,
        timezone: true,
        command: true,
        timeoutSeconds: true,
        maxAttempts: true,
        retryDelaySeconds: true,
        nextRunAt: true,
        retryAt: true,
        runsOnHostId: true,
        runsSince: true,
        application: {
            select: {
                id: true,
                slug: true,
                currentDeploymentId: true,
                environment: { select: { project: { select: { slug: true } } } }
            }
        }
    }
} as const;

/** The jobs a server should be running: of services on it, switched on. */
const onHost = (hostId: string) => ({
    enabled: true,
    application: { binnedAt: null, target: { kind: "host", hostId, runtime: "compose" } }
});

async function jobsOn(hostId: string) {
    return prisma.serviceCron.findMany({
        where: onHost(hostId),
        orderBy: { id: "asc" },
        ...owned
    });
}
type OwnedJob = Awaited<ReturnType<typeof jobsOn>>[number];

/** Take back the jobs whose service is no longer on the server that runs them, or that
 *  were switched off. */
async function release(): Promise<void> {
    const held = await prisma.serviceCron.findMany({
        where: { runsOnHostId: { not: null } },
        select: {
            id: true,
            enabled: true,
            runsOnHostId: true,
            application: {
                select: {
                    binnedAt: true,
                    target: { select: { kind: true, hostId: true, runtime: true } }
                }
            }
        }
    });
    const stray = held.filter(({ enabled, runsOnHostId, application: { binnedAt, target } }) => {
        const stays =
            target.kind === "host" && target.runtime === "compose" && target.hostId === runsOnHostId;
        return !enabled || binnedAt !== null || !stays;
    });
    if (stray.length === 0) return;
    await prisma.serviceCron.updateMany({
        where: { id: { in: stray.map((one) => one.id) } },
        data: { runsOnHostId: null, runsSince: null }
    });
}

/** Give a server the jobs nobody has started here. One that changes meanwhile, because
 *  its firing was claimed or somebody edited it, is left for the next pass. */
async function claim(hostId: string, jobs: readonly OwnedJob[]): Promise<void> {
    const free = jobs.filter((job) => !job.runsOnHostId && job.nextRunAt && !job.retryAt);
    if (free.length === 0) return;
    const going = new Set(
        (
            await prisma.serviceCronRun.findMany({
                where: { cronId: { in: free.map((job) => job.id) }, status: "running" },
                select: { cronId: true }
            })
        ).map((run) => run.cronId)
    );
    for (const job of free) {
        if (going.has(job.id)) continue;
        await prisma.serviceCron.updateMany({
            where: { id: job.id, runsOnHostId: null, nextRunAt: job.nextRunAt, retryAt: null },
            // The firing still to come is the server's.
            data: { runsOnHostId: hostId, runsSince: new Date(job.nextRunAt!.getTime() - 60_000) }
        });
    }
}

const seconds = (at: Date): number => Math.floor(at.getTime() / 1000);
const listed = (values: ReadonlySet<number>): number[] => [...values].sort((a, b) => a - b);

/** One job as the server reads it. The same shape as `timetable.example.json`. */
export function timetableJob(
    job: Pick<
        OwnedJob,
        "id" | "schedule" | "timezone" | "command" | "timeoutSeconds" | "maxAttempts" | "retryDelaySeconds"
    > & { readonly runsSince: Date | null },
    at: { readonly container: string; readonly project: string },
    now: Date
) {
    const schedule = core.parseCron(job.schedule);
    return {
        id: job.id,
        container: at.container,
        project: at.project,
        command: job.command,
        timeoutSeconds: job.timeoutSeconds,
        maxAttempts: job.maxAttempts,
        retryDelaySeconds: job.retryDelaySeconds,
        since: seconds(job.runsSince ?? now),
        minutes: listed(schedule.minutes),
        hours: listed(schedule.hours),
        days: listed(schedule.days),
        months: listed(schedule.months),
        weekdays: listed(schedule.weekdays),
        anyDay: schedule.anyDay,
        anyWeekday: schedule.anyWeekday,
        // From the start of the year, so it is not sent again every day. Long enough
        // to outlast any outage.
        offsets: core
            .clockOffsets(job.timezone, new Date(Date.UTC(now.getUTCFullYear(), 0, 1)), 5)
            .map(({ from, minutes }) => [seconds(from), minutes] as const)
    };
}

async function timetable(jobs: readonly OwnedJob[], now: Date) {
    const apps = [...new Map(jobs.map((job) => [job.application.id, job.application])).values()];
    const releases = await servingReleases(apps);
    const rows = jobs.flatMap((job) => {
        const { application: app } = job;
        const serving = releases.get(app.id);
        if (!serving) return [];
        // The service's own project, which every release's name starts with: what the
        // server looks in between a deploy and the next time it is told.
        const { project } = serviceRef(app.environment.project.slug, app.slug, app.id);
        return [timetableJob(job, { container: serving.name, project }, now)];
    });
    const stamp = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
    return { stamp, jobs: rows };
}

/** What a server holds, or null when it cannot say: it is away, or its guard is older
 *  than this and runs nothing. */
async function read(hostId: string): Promise<z.infer<typeof heldSchema> | null> {
    const answer = await askServerGuard(hostId, "timetable-read");
    if (!answer || answer.code !== 0) return null;
    try {
        const parsed = heldSchema.safeParse(JSON.parse(answer.output));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Keep the runs a server reports, and say so when the last try of a job failed. */
export async function keepRuns(hostId: string, runs: readonly ServerRun[]): Promise<void> {
    const ids = [...new Set(runs.map((run) => run.job))];
    if (ids.length === 0) return;
    // Only of jobs that are this server's: it speaks for no other.
    const known = new Map(
        (
            await prisma.serviceCron.findMany({
                where: {
                    id: { in: ids },
                    OR: [{ runsOnHostId: hostId }, { application: { target: { hostId } } }]
                },
                select: {
                    id: true,
                    name: true,
                    lastRunAt: true,
                    runsOnHostId: true,
                    application: {
                        select: {
                            id: true,
                            name: true,
                            environment: {
                                select: {
                                    project: {
                                        select: { id: true, name: true, ownerId: true, orgId: true }
                                    }
                                }
                            }
                        }
                    }
                }
            })
        ).map((cron) => [cron.id, cron])
    );
    const had = new Map(
        (
            await prisma.serviceCronRun.findMany({
                where: { serverKey: { in: runs.map((run) => run.id) } },
                select: { serverKey: true, status: true }
            })
        ).map((row) => [row.serverKey, row.status])
    );
    const ended = new Map<string, { id: string; run: ServerRun; error: string | null }>();
    for (const run of runs) {
        const cron = known.get(run.job);
        if (!cron) continue;
        // Kept already, and only the answer that would have cleared it there was lost.
        const before = had.get(run.id);
        if (before && before !== "running") continue;
        // Its service had just left for another server.
        if (run.reason === "notRunning" && cron.runsOnHostId !== hostId) continue;
        const error = crons.runError(run.reason, run.exitCode);
        const outcome = {
            status: run.status,
            exitCode: run.exitCode,
            output: run.output,
            error,
            finishedAt: run.finishedAt === null ? null : new Date(run.finishedAt * 1000)
        };
        const { id } = await prisma.serviceCronRun.upsert({
            where: { serverKey: run.id },
            create: {
                ...outcome,
                cronId: cron.id,
                serverKey: run.id,
                trigger: run.trigger,
                attempt: run.attempt,
                startedAt: new Date(run.startedAt * 1000)
            },
            update: outcome,
            select: { id: true }
        });
        // They come oldest first, so the last one stands.
        if (run.status !== "running" && run.status !== "skipped")
            ended.set(cron.id, { id, run, error });
    }
    for (const [cronId, { id, run, error }] of ended) {
        const cron = known.get(cronId)!;
        const startedAt = new Date(run.startedAt * 1000);
        if (cron.lastRunAt && cron.lastRunAt > startedAt) continue;
        await prisma.serviceCron.updateMany({
            where: { id: cronId },
            data: { lastRunAt: startedAt, lastStatus: run.status }
        });
        await crons.pruneRuns(cronId);
        // Once per job however many failed while nobody could hear about it.
        if (run.status !== "succeeded" && !run.retrying) await crons.tellFailed(cron, id, error);
    }
}

/** Collect from one server and give it what it should be running. Whether it runs its
 *  own jobs. */
async function syncServer(hostId: string, now: Date): Promise<boolean> {
    let held = await read(hostId);
    if (!held) return false;
    for (let round = 0; round < COLLECTIONS; round += 1) {
        await keepRuns(hostId, held.runs);
        const done = held.runs.filter((run) => run.status !== "running").map((run) => run.id);
        if (done.length === 0) break;
        const cleared = await askServerGuard(hostId, "timetable-done", JSON.stringify(done));
        if (cleared?.code !== 0 || !held.more) break;
        const next = await read(hostId);
        if (!next) return false;
        held = next;
    }

    await claim(hostId, await jobsOn(hostId));
    const jobs = (await jobsOn(hostId)).filter((job) => job.runsOnHostId === hostId);
    const wanted = await timetable(jobs, now);
    if (wanted.stamp !== held.stamp) {
        const taken = await askServerGuard(hostId, "timetable", JSON.stringify(wanted));
        if (taken?.code !== 0) {
            console.error("polaris: a server did not take its scheduled jobs:", taken?.output);
            return false;
        }
    }
    // Only shown: the server works out its own.
    for (const job of jobs) {
        if (job.nextRunAt && job.nextRunAt > now) continue;
        await prisma.serviceCron.updateMany({
            where: { id: job.id, runsOnHostId: hostId, nextRunAt: job.nextRunAt },
            data: { nextRunAt: core.nextCronRun(core.parseCron(job.schedule), now, job.timezone) }
        });
    }
    return true;
}

/** Every server Polaris deploys to, or one. Returns how many run theirs. */
export async function syncServerTimetables(
    only?: string,
    now = new Date()
): Promise<{ servers: number; away: number }> {
    await release();
    const targets = await prisma.deployTarget.findMany({
        where: {
            kind: "host",
            runtime: "compose",
            hostId: only ?? { not: null },
            // With jobs or not: one whose last job was deleted has to be told.
            host: { status: "active" }
        },
        select: { hostId: true }
    });
    const hosts = [...new Set(targets.flatMap((target) => target.hostId ?? []))];
    const synced = await inBatches(hosts, SERVER_LANES, (hostId) =>
        syncServer(hostId, now).catch((error: unknown) => {
            console.error("polaris: a server's scheduled jobs could not be looked at:", error);
            return false;
        })
    );
    const servers = synced.filter(Boolean).length;
    return { servers, away: hosts.length - servers };
}

/** After somebody changes a service's jobs: tell its server now rather than within the
 *  minute. In the background, since the change is kept either way. */
export function refreshServiceTimetable(applicationId: string): void {
    void prisma.application
        .findUnique({
            where: { id: applicationId },
            select: { target: { select: { kind: true, hostId: true } } }
        })
        .then((app) =>
            app?.target.kind === "host" && app.target.hostId
                ? syncServerTimetables(app.target.hostId)
                : undefined
        )
        .catch((error: unknown) => {
            console.error("polaris: a server could not be told of its scheduled jobs:", error);
        });
}
