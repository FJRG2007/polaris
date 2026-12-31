/**
 * Running what is queued: start a contained run on its pool's machine while the
 * pool has room, follow the ones running, fire due schedules, and report each
 * outcome on the commit.
 *
 * Server-only.
 */

import * as forge from "./api";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { randomUUID } from "node:crypto";
import { appBaseUrl } from "@/lib/domain-service";
import { accountAuth, nextSchedule, unseal } from "./store";
import { callbackRoute } from "@/lib/runners/callback-route";
import type { ForgeAccount, ForgePipeline } from "@polaris/db";
import { CLONE_AUTH_ENV, jobScript, runResult } from "./job-script";
import { openRunnerMachine, poolServerId } from "@/lib/runners/runner-machine";
import { resolveRunnerRelease, runnerPlatform } from "@/lib/runners/runner-release";

/** How much of a run's output is kept. */
const LOG_MAX = 8000;
/** A run claimed this long ago with no container never started. */
const START_GRACE_MS = 20 * 60_000;

type Pipeline = ForgePipeline & { account: ForgeAccount };

export async function publishStatus(
    pipeline: Pipeline,
    sha: string,
    status: forge.ForgeStatus
): Promise<void> {
    try {
        const url = `${(await appBaseUrl()).replace(/\/+$/, "")}/apps/runners/forges`;
        await forge.setStatus(accountAuth(pipeline.account), pipeline.repo, sha, {
            status,
            context: `polaris/${pipeline.workflow ?? "ci"}`,
            url,
            description: { pending: "Queued", success: "Passed", failed: "Failed" }[status]
        });
    } catch (error) {
        // The run stands either way; only the mark on the commit is missing.
        console.error("polaris: could not report a run to its forge:", error);
    }
}

async function finish(
    run: { id: string; sha: string; pipeline: Pipeline },
    state: "success" | "failed",
    log: string
): Promise<void> {
    const done = await prisma.forgeRun.updateMany({
        where: { id: run.id, state: "running" },
        data: { state, log: log.slice(-LOG_MAX), finishedAt: new Date() }
    });
    if (done.count > 0) await publishStatus(run.pipeline, run.sha, state);
}

const withPool = {
    pipeline: { include: { account: true, pool: true } }
} as const;

async function settleRunning(): Promise<void> {
    const running = await prisma.forgeRun.findMany({
        where: { state: "running" },
        include: withPool,
        take: 200
    });
    for (const run of running) {
        const { pool } = run.pipeline;
        const age = Date.now() - (run.startedAt ?? run.createdAt).getTime();
        try {
            const machine = await openRunnerMachine(poolServerId(pool.hostId), pool.ownerId);
            try {
                const handle = { isolation: "container" as const, handle: run.name ?? "" };
                const overdue = age > core.RUNNER_JOB_MAX_MINUTES * 60_000;
                // Just claimed: the container may not exist yet.
                const full = ((await machine.diskBytes(handle)) ?? 0) > core.RUNNER_JOB_MAX_DISK_BYTES;
                if (!overdue && !full && (await machine.isAlive(handle))) continue;
                if (!overdue && !full && age < START_GRACE_MS && !run.marker) continue;
                const remains = await machine.reap(handle.handle, handle);
                await finish(run, runResult(remains.log, run.marker ?? "-"), remains.log);
            } finally {
                machine.close();
            }
        } catch (error) {
            console.error("polaris: could not follow a forge run:", error);
            if (age > core.RUNNER_JOB_MAX_MINUTES * 60_000)
                await finish(run, "failed", "The machine could not be reached.");
        }
    }
}

type Queued = Awaited<ReturnType<typeof queuedRuns>>[number];

async function queuedRuns() {
    return prisma.forgeRun.findMany({
        where: { state: "queued", pipeline: { pool: { enabled: true, isolation: "container" } } },
        orderBy: { createdAt: "asc" },
        include: withPool,
        take: 200
    });
}

async function startRun(run: Queued): Promise<void> {
    const { pipeline } = run;
    const { pool } = pipeline;
    const name = core.runnerName(pool.name, run.id);
    const claimed = await prisma.forgeRun.updateMany({
        where: { id: run.id, state: "queued" },
        data: { state: "running", name, startedAt: new Date() }
    });
    if (claimed.count === 0) return;
    try {
        const auth = accountAuth(pipeline.account);
        const machine = await openRunnerMachine(poolServerId(pool.hostId), pool.ownerId);
        try {
            const probed = await machine.probe();
            const platform = runnerPlatform(probed.platform, probed.arch);
            if (!platform || !probed.containerEngine)
                throw new Error("The pool's machine cannot run contained jobs.");
            const release = await resolveRunnerRelease(platform);
            await machine.prepare(release, "container");
            const secrets =
                run.secrets && pipeline.sealedSecrets
                    ? (JSON.parse(unseal(pipeline.sealedSecrets)) as Record<string, string>)
                    : {};
            const marker = randomUUID();
            const cloneBase = auth.baseUrl.replace(/\/+$/, "");
            const script = jobScript({
                cloneUrl: `${cloneBase}/${pipeline.repo}.git`,
                fetchRef: run.fetchRef,
                sha: run.sha,
                event: run.event,
                eventPayload: run.payload,
                defaultBranch: pipeline.defaultBranch,
                workflow: pipeline.workflow,
                labels: [
                    ...(pipeline.labels as string[]),
                    ...(JSON.parse(pool.labels) as string[])
                ],
                secretNames: Object.keys(secrets),
                marker
            });
            await machine.start({
                name,
                isolation: "container",
                release,
                jitConfig: "-",
                limits: core.runnerContainerLimits(probed.resources, pool.maxConcurrent),
                // A forge on the LAN is the one private address the run needs.
                callback: await callbackRoute(auth.baseUrl),
                guard: script,
                secrets: { ...secrets, [CLONE_AUTH_ENV]: forge.cloneCredential(auth) },
                job: true
            });
            // Its marker is what says the container was started.
            await prisma.forgeRun.update({ where: { id: run.id }, data: { marker } });
        } finally {
            machine.close();
        }
    } catch (error) {
        console.error("polaris: could not start a forge run:", error);
        const reason = error instanceof Error ? error.message : "The run could not be started.";
        await finish(run, "failed", reason);
    }
}

async function startQueued(): Promise<void> {
    const queued = await queuedRuns();
    for (const run of queued) {
        const { pool } = run.pipeline;
        if (!pool.enabled || pool.isolation !== "container") continue;
        const [jobs, runs] = await Promise.all([
            prisma.runnerJob.count({
                where: { poolId: pool.id, state: { in: [...core.RUNNER_JOB_LIVE_STATES] } }
            }),
            prisma.forgeRun.count({ where: { state: "running", pipeline: { poolId: pool.id } } })
        ]);
        if (jobs + runs < pool.maxConcurrent) await startRun(run);
    }
}

async function fireSchedules(now: Date): Promise<void> {
    const due = await prisma.forgePipeline.findMany({
        where: { enabled: true, nextRunAt: { lte: now } },
        include: { account: true },
        take: 50
    });
    for (const pipeline of due) {
        const at = pipeline.nextRunAt as Date;
        const triggers = core.forgeTriggersSchema.parse(pipeline.triggers);
        const claimed = await prisma.forgePipeline.updateMany({
            where: { id: pipeline.id, nextRunAt: at },
            data: { nextRunAt: nextSchedule(triggers, now) }
        });
        if (claimed.count === 0) continue;
        // Imported here: queueing reports back through this module.
        const { queueRun } = await import("./events");
        const before = new Date(at.getTime() - 60_000);
        for (const trigger of triggers) {
            if (nextSchedule([trigger], before)?.getTime() !== at.getTime()) continue;
            const branch = trigger.branch || pipeline.defaultBranch;
            try {
                const auth = accountAuth(pipeline.account);
                const sha = await forge.branchSha(auth, pipeline.repo, branch);
                await queueRun(pipeline, {
                    dedupe: `schedule:${at.getTime()}:${branch}`,
                    trigger: "schedule",
                    event: "schedule",
                    ref: branch,
                    fetchRef: `refs/heads/${branch}`,
                    sha,
                    actor: "",
                    payload: { schedule: trigger.cron ?? "" },
                    secrets: true
                });
            } catch (error) {
                console.error("polaris: could not queue a scheduled run:", error);
            }
        }
    }
}

let passing: Promise<void> | null = null;

/** One pass: settle, then start. Never two at once in one process. */
export function kickForgeRuns(): Promise<void> {
    passing ??= (async () => {
        await settleRunning();
        await startQueued();
    })()
        .catch((error) => console.error("polaris: forge runs pass failed:", error))
        .finally(() => {
            passing = null;
        });
    return passing;
}

/** The minute's work. */
export async function tickForgeRuns(): Promise<void> {
    await fireSchedules(new Date());
    await kickForgeRuns();
}
