/**
 * One job of a run on a machine: claimed once, started in its throwaway
 * container, watched, and read back. What is kept of it survives a restart of
 * the dashboard, so a later pass picks up where this one stopped.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import { github } from "../ci-repos";
import { loadEnv } from "@polaris/config";
import { keepCommit } from "./code-store";
import type { Value } from "./expressions";
import { readFile } from "node:fs/promises";
import { markServed } from "../runner-demand";
import { storedResources } from "../resources";
import { buildJobMessage } from "./job-message";
import { activeRuns, jobValues } from "./advance";
import { randomUUID, randomBytes } from "node:crypto";
import { runnerApiToken } from "@/lib/github-runners";
import { trustedRun, type TrustFacts } from "./trust";
import type { RunnerRelease } from "../runner-release";
import { resultFromLog, JOB_RESULT_MARKER } from "./job-result";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import { repositoryScope } from "@/lib/github-installation-scope";
import { readWorkflow, type Job, type Workflow } from "./workflow";
import { ENGINE_IMAGE, enginePath, FILES, STOP_GRACE_SECONDS } from "./box";
import { ActionError, collectActions, type ActionFetch } from "./action-store";
import { githubAppInstallationToken, GitHubStatusError } from "@/lib/github-service";
import { openRunnerMachine, poolServerId, type RunnerMachine } from "../runner-machine";
import { filled, githubContext, runsHere, tokenPermissions, type RunContext } from "./plan";
import {
    allowedBy,
    EngineRefusal,
    ENGINE_LIVE,
    heldSecrets,
    poolLabels,
    servingPools,
    type ServingPool
} from "./serving";
import {
    runnerContainerLimits,
    runnerHostBusy,
    RUNNER_JOB_LIVE_STATES,
    RUNNER_JOB_MAX_DISK_BYTES
} from "@polaris/core";

/** A claim this old belongs to a dashboard that stopped before the job began. */
const CLAIM_MS = 15 * 60_000;
const MAX_ATTEMPTS = 3;
/** Past the job's own limit, which the driver keeps, before it is ended. */
const OVERTIME_MS = 10 * 60_000;
const LOG_KEPT = 200_000;
/** As long as GitHub leaves a job queued. */
const QUEUE_MS = 24 * 60 * 60 * 1000;

type Run = Awaited<ReturnType<typeof activeRuns>>[number];
type QueuedRow = Run["jobs"][number];
type LiveRow = Awaited<ReturnType<typeof liveRows>>[number];

const liveRows = () =>
    prisma.runnerEngineJob.findMany({
        where: { state: { in: ENGINE_LIVE } },
        include: { run: { select: { repoKey: true, workflow: true } } }
    });

// --- Tokens -----------------------------------------------------------------

/** The job's repository token, narrowed to what the workflow asks for. Empty
 *  when GitHub does not answer: a job that needs none still runs. */
async function mintToken(repoKey: string, workflow: Workflow, job: Job): Promise<string> {
    const asked = repositoryScope(repoKey, tokenPermissions(workflow, job));
    if (!asked) throw new EngineRefusal("Not a repository");
    let token: string | null;
    try {
        token = await githubAppInstallationToken(asked.owner, asked.scope);
    } catch (error) {
        if (error instanceof GitHubStatusError && error.status < 500) {
            throw new EngineRefusal("The GitHub App is not granted the permissions this workflow asks for");
        }
        return "";
    }
    if (token === null) throw new EngineRefusal("This needs the Polaris GitHub App installed on the repository");
    return token;
}

async function revoke(token: string): Promise<void> {
    if (!token) return;
    await fetch("https://api.github.com/installation/token", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(10_000)
    }).catch(() => undefined);
}

function storedToken(row: { tokenValue: Uint8Array | null; tokenNonce: Uint8Array | null; tokenKeyId: string | null }) {
    if (!row.tokenValue || !row.tokenNonce || !row.tokenKeyId) return "";
    try {
        const blob = { ciphertext: Buffer.from(row.tokenValue), nonce: Buffer.from(row.tokenNonce), keyId: row.tokenKeyId };
        return decryptSecret(blob, loadEnv().POLARIS_MASTER_KEY);
    } catch {
        return "";
    }
}

// --- Ending -----------------------------------------------------------------

/** The worker masks what it writes; a step can write past it, so it is done
 *  again here before anything is kept. */
export function masked(log: string, secrets: readonly string[]): string {
    const values = secrets.flatMap((secret) => [secret, ...secret.split(/\r?\n/)]);
    let out = log;
    for (const value of [...values].sort((a, b) => b.length - a.length)) {
        if (value.trim().length >= 3) out = out.replaceAll(value, "***");
    }
    return out;
}

const OUTCOME = {
    succeeded: "success",
    succeededWithIssues: "success",
    failed: "failure",
    abandoned: "failure",
    canceled: "cancelled",
    skipped: "skipped"
} as const;

interface Ending {
    readonly result: string;
    readonly reason?: string;
    readonly outputs?: Record<string, string>;
    readonly log?: string;
}

/** Write how a job ended, once however many dashboards notice it. */
async function finish(row: { id: string }, ending: Ending): Promise<boolean> {
    const done = await prisma.runnerEngineJob.updateMany({
        where: { id: row.id, state: { in: ENGINE_LIVE } },
        data: {
            state: "done",
            result: ending.result,
            reason: ending.reason ?? null,
            outputs: ending.outputs,
            log: ending.log,
            tokenValue: null,
            tokenNonce: null,
            tokenKeyId: null,
            finishedAt: new Date()
        }
    });
    return done.count > 0;
}

async function secretValues(row: LiveRow): Promise<string[]> {
    const pool = (await servingPools(row.run.repoKey)).find((each) => each.id === row.poolId);
    const held = pool ? await heldSecrets(pool, row.run.repoKey) : {};
    return [...Object.values(held), storedToken(row)].filter(Boolean);
}

async function collect(machine: RunnerMachine, row: LiveRow): Promise<void> {
    const raw = await machine.jobLog(row.container!);
    const read = resultFromLog(raw);
    const text = raw
        .split("\n")
        .filter((line) => !line.startsWith(JOB_RESULT_MARKER))
        .join("\n");
    const log = masked(text, await secretValues(row)).slice(-LOG_KEPT);
    const token = storedToken(row);

    let ending: Ending;
    if (read?.truncated) {
        ending = { result: "failure", reason: "The job's outputs are too large to pass on", log };
    } else if (read?.result) {
        ending = { result: OUTCOME[read.result], outputs: read.outputs, log };
    } else if (row.cancelRequestedAt) {
        ending = { result: "cancelled", log };
    } else {
        ending = { result: "failure", reason: "The job's container ended without a result", log };
    }
    if (!(await finish(row, ending))) return;
    await machine.removeJob(row.container!);
    await revoke(token);
}

async function machineFor(row: { poolId: string | null; hostId: string | null }): Promise<RunnerMachine | null> {
    const pool = row.poolId
        ? await prisma.runnerPool.findUnique({ where: { id: row.poolId }, select: { ownerId: true } })
        : null;
    if (!pool) return null;
    return openRunnerMachine(poolServerId(row.hostId), pool.ownerId);
}

async function watch(machine: RunnerMachine, row: LiveRow, now: number): Promise<void> {
    const name = row.container!;
    if (row.state === "starting") {
        if (row.claimedAt && now - row.claimedAt.getTime() < CLAIM_MS) return;
        // The go file is only written once the row says running, so nothing of
        // this job has started and it may be tried again.
        await machine.removeJob(name);
        if (row.attempts >= MAX_ATTEMPTS) {
            await finish(row, { result: "failure", reason: "The machine did not start the job" });
            return;
        }
        await prisma.runnerEngineJob.updateMany({
            where: { id: row.id, state: "starting", container: name },
            data: { state: "queued", container: null, poolId: null, hostId: null, claimedAt: null }
        });
        return;
    }
    const state = await machine.jobState(name);
    // A machine that does not answer says nothing about the job.
    if (state === "unknown") return;
    if (state !== "running") return collect(machine, row);

    const limit = (row.timeoutMinutes * 60_000) + OVERTIME_MS;
    const late = row.startedAt !== null && now - row.startedAt.getTime() > limit;
    const written = late || row.cancelRequestedAt ? null : await machine.diskBytes({ isolation: "container", handle: name });
    if (late || row.cancelRequestedAt || (written !== null && written > RUNNER_JOB_MAX_DISK_BYTES)) {
        await machine.stopJob(name, STOP_GRACE_SECONDS);
    }
}

export async function watchJobs(now = Date.now()): Promise<void> {
    for (const row of await liveRows()) {
        let machine: RunnerMachine | null = null;
        try {
            machine = await machineFor(row);
            // Its pool is gone; the machine's sweep takes the container with it.
            if (!machine) {
                await finish(row, { result: "failure", reason: "The pool running this job was removed" });
                continue;
            }
            await watch(machine, row, now);
        } catch (error) {
            console.error("polaris: could not look at a job:", error);
        } finally {
            machine?.close();
        }
    }
}

// --- Starting ---------------------------------------------------------------

/** Who wrote the code, asked again right before it runs. GitHub's answer when it
 *  gives one, else what the event said. */
async function trustNow(run: Run): Promise<TrustFacts> {
    const context = run.context as unknown as RunContext;
    let payload = context.facts as TrustFacts["payload"];
    if (context.event === "pull_request") {
        const [owner = "", repo = ""] = run.repoKey.split("/");
        const res = await github({ owner, repo }, `/pulls/${context.number}`).catch(() => null);
        if (res?.ok) payload = { pull_request: (await res.json()) as TrustFacts["payload"]["pull_request"] };
    }
    return { event: context.event, ref: context.ref, repository: run.repoKey, payload };
}

/** Take the job, if it is still waiting and there is room for it. One lock for
 *  every claim, so two dashboards count the same jobs. */
async function claim(
    pool: ServingPool,
    run: Run,
    row: QueuedRow,
    container: string,
    maxParallel: number
): Promise<boolean> {
    return prisma.$transaction(async (db) => {
        await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('polaris-runner-engine'))`;
        const engine = { state: { in: ENGINE_LIVE } };
        const runners = { poolId: pool.id, state: { in: [...RUNNER_JOB_LIVE_STATES] } };
        const inPool = (await db.runnerEngineJob.count({ where: { ...engine, poolId: pool.id } })) +
            (await db.runnerJob.count({ where: runners }));
        if (inPool >= pool.maxConcurrent) return false;
        if (pool.perTargetConcurrent !== null) {
            const [owner, repo] = run.repoKey.split("/");
            const own =
                (await db.runnerEngineJob.count({
                    where: { ...engine, poolId: pool.id, run: { repoKey: run.repoKey } }
                })) + (await db.runnerJob.count({ where: { ...runners, targetOwner: owner, targetRepo: repo } }));
            if (own >= pool.perTargetConcurrent) return false;
        }
        const legs = await db.runnerEngineJob.count({ where: { ...engine, runId: run.id, jobId: row.jobId } });
        if (legs >= maxParallel) return false;
        if (row.concurrencyGroup) {
            const busy = await db.runnerEngineJob.count({
                where: { ...engine, concurrencyGroup: row.concurrencyGroup, run: { repoKey: run.repoKey } }
            });
            if (busy > 0) return false;
        }
        const taken = await db.runnerEngineJob.updateMany({
            where: { id: row.id, state: "queued" },
            data: {
                state: "starting",
                poolId: pool.id,
                hostId: pool.hostId,
                container,
                claimedAt: new Date(),
                attempts: { increment: 1 }
            }
        });
        return taken.count === 1;
    });
}

const actionFetch = (repoKey: string): ActionFetch => {
    const [owner = "", repo = ""] = repoKey.split("/");
    return async (action, path, init = {}) => {
        const token = await runnerApiToken(owner, repo);
        return fetch(`https://api.github.com/repos/${action}${path}`, {
            ...init,
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: "application/vnd.github+json",
                ...(init.headers as Record<string, string> | undefined)
            },
            cache: "no-store",
            signal: init.signal ?? AbortSignal.timeout(15_000)
        });
    };
};

const driverSource = () => readFile(join(process.cwd(), "src/lib/runners/engine/worker-driver.mjs"));

async function launch(
    machine: RunnerMachine,
    pool: ServingPool,
    run: Run,
    row: QueuedRow,
    workflow: Workflow,
    job: Job,
    container: string
): Promise<void> {
    const context = run.context as unknown as RunContext;
    const { values, needs } = jobValues(run, workflow, job, run.jobs);
    const trust = await trustNow(run);
    if (!trustedRun(trust)) throw new EngineRefusal("Who wrote this code is no longer someone it may run for");

    const token = await mintToken(run.repoKey, workflow, job);
    if (token) {
        const blob = encryptSecret(token, loadEnv().POLARIS_MASTER_KEY);
        await prisma.runnerEngineJob.update({
            where: { id: row.id },
            data: { tokenValue: blob.ciphertext, tokenNonce: blob.nonce, tokenKeyId: blob.keyId }
        });
    }
    const secrets = await heldSecrets(pool, run.repoKey);
    const actions = await collectActions(
        job.steps.flatMap((step) => (step.uses === undefined ? [] : [step.uses])),
        () => keepCommit(run.repoKey, run.sha),
        actionFetch(run.repoKey)
    );
    const own = await prisma.runnerEngineJob.findUniqueOrThrow({
        where: { id: row.id },
        select: { timeoutMinutes: true, name: true, index: true }
    });
    const message = buildJobMessage(
        trust,
        workflow,
        { ...job, name: own.name, "timeout-minutes": own.timeoutMinutes },
        {
            ids: { plan: run.id, timeline: randomUUID(), job: row.id },
            accessToken: randomBytes(32).toString("hex"),
            token,
            secrets,
            github: githubContext(run, workflow.name ?? run.workflow, context, job.id),
            vars: (context.facts.vars ?? {}) as Record<string, string>,
            matrix: (row.matrix ?? {}) as Record<string, Value>,
            strategy: {
                "job-index": own.index,
                "job-total": run.jobs.filter((each) => each.jobId === job.id).length,
                "fail-fast": String(filled(job.strategy?.["fail-fast"] ?? true, values)) !== "false"
            },
            needs
        }
    );
    const files = actions.map((action, at) => ({ ...action, into: `.polaris-action-${at}.tar.gz` }));
    const sent = {
        ...message,
        polarisEnv: secrets,
        polarisActions: Object.fromEntries(
            files.map((action) => [action.key, { name: action.name, sha: action.sha, file: action.into }])
        )
    };

    await machine.prepare({ image: ENGINE_IMAGE } as RunnerRelease, "container");
    const probed = await machine.probe();
    const resources = storedResources(pool);
    await machine.startJob({
        name: container,
        image: ENGINE_IMAGE,
        limits: runnerContainerLimits(probed.resources, pool.maxConcurrent, resources),
        priority: resources.priority
    });
    try {
        for (const action of files) {
            await machine.writeJobFile(container, enginePath(action.into), await readFile(action.file));
        }
        await machine.writeJobFile(container, enginePath(FILES.driver), await driverSource());
        await machine.writeJobFile(container, enginePath(FILES.job), Buffer.from(JSON.stringify(sent), "utf8"));
    } catch (error) {
        console.error("polaris: could not hand a job over:", error);
        throw new EngineRefusal(
            "The host service could not receive the job. Update Polaris from Settings and run it again."
        );
    }

    const now = await prisma.runnerEngineJob.findUnique({
        where: { id: row.id },
        select: { cancelRequestedAt: true }
    });
    if (now?.cancelRequestedAt && !run.cancelRequestedAt) {
        await finish(row, { result: "cancelled" });
        await machine.removeJob(container);
        await revoke(token);
        return;
    }
    // Before the go file: from here on the job counts as run.
    const going = await prisma.runnerEngineJob.updateMany({
        where: { id: row.id, state: "starting", container },
        data: { state: "running", startedAt: new Date() }
    });
    if (going.count === 0) {
        await machine.removeJob(container);
        return;
    }
    // A failure here leaves the container to give up by itself, and be read back.
    await machine
        .writeJobFile(container, enginePath(FILES.go), Buffer.alloc(0))
        .catch((error) => console.error("polaris: could not start a job:", error));
}

const readable = (error: unknown) =>
    error instanceof EngineRefusal || error instanceof ActionError || (error as Error)?.name === "JobMessageError"
        ? (error as Error).message
        : null;

async function refuse(id: string, reason: string): Promise<void> {
    await prisma.runnerEngineJob.updateMany({
        where: { id, state: "queued" },
        data: { state: "done", result: "failure", reason, finishedAt: new Date() }
    });
}

async function startOne(run: Run, row: QueuedRow, workflow: Workflow, job: Job): Promise<void> {
    const { values } = jobValues(run, workflow, job, run.jobs);
    const own = { ...values, matrix: (row.matrix ?? {}) as Value };
    const runsOn = [filled(job["runs-on"], own)].flat().map(String);
    const pools = await servingPools(run.repoKey);
    const fitting = pools.filter((pool) => runsHere(runsOn, poolLabels(pool)));
    if (fitting.length === 0) return refuse(row.id, `No pool here serves runs-on: ${runsOn.join(", ")}`);
    const maxParallel = Number(filled(job.strategy?.["max-parallel"] ?? 0, own)) || Number.MAX_SAFE_INTEGER;

    for (const pool of fitting) {
        // Over its budget for now: it waits, as a runner would.
        if (pool.targets[0]?.blocked) continue;
        try {
            await allowedBy(pool, run.repoKey, run.event);
        } catch (error) {
            const why = readable(error);
            if (!why) throw error;
            return refuse(row.id, why);
        }
        const machine = await openRunnerMachine(poolServerId(pool.hostId), pool.ownerId);
        try {
            const resources = storedResources(pool);
            if (resources.pauseWhenBusy) {
                const probed = await machine.probe();
                if (runnerHostBusy(probed.resources, resources, false)) continue;
            }
            const container = `polaris-engine-${randomBytes(10).toString("hex")}`;
            if (!(await claim(pool, run, row, container, maxParallel))) continue;
            try {
                await launch(machine, pool, run, row, workflow, job, container);
                const target = pool.targets[0];
                if (target) await markServed(target.id);
            } catch (error) {
                const why = readable(error);
                if (!why) console.error("polaris: could not start a job:", error);
                const token = await prisma.runnerEngineJob
                    .findUnique({ where: { id: row.id } })
                    .then((stored) => (stored ? storedToken(stored) : ""));
                await finish(row, { result: "failure", reason: why ?? "The machine did not start the job" });
                await machine.removeJob(container);
                await revoke(token);
            }
            return;
        } finally {
            machine.close();
        }
    }
}

/** Start what is waiting, oldest run first. */
export async function startJobs(now = Date.now()): Promise<void> {
    for (const run of await activeRuns()) {
        if (run.state !== "running") continue;
        const read = readWorkflow(run.source);
        if ("refusals" in read) continue;
        for (const row of run.jobs.filter((each) => each.state === "queued").sort((a, b) => a.index - b.index)) {
            const job = read.workflow.jobs.find((each) => each.id === row.jobId);
            if (!job) continue;
            if (now - run.createdAt.getTime() > QUEUE_MS) {
                await refuse(row.id, "No runner became free for this job within a day");
                continue;
            }
            try {
                await startOne(run, row, read.workflow, job);
            } catch (error) {
                console.error("polaris: could not start a job:", error);
            }
        }
    }
}
