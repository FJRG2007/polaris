/**
 * Placing each queued job of a grouped pool, and seeing it through.
 *
 * Unlike a plain pool, which keeps runners waiting, a grouped one starts a
 * runner only for a job that is queued: a runner waiting at a provider spends the
 * account's minutes. Every attempt mints its own one-job registration, so a
 * member that refuses or never starts costs nothing but time - the registration
 * is removed and the job goes to the next member.
 */

import { prisma } from "@polaris/db";
import { randomUUID } from "node:crypto";
import { targetKey } from "../runner-scope";
import { parseLabels } from "../runner-labels";
import { secretsForTarget } from "../runner-secrets";
import { resolveRunnerRelease } from "../runner-release";
import { policyFor, visibilityOf } from "../runner-repo-config";
import {
    createRunnerJitConfig,
    deleteGithubRunner,
    listGithubRunners,
    type GithubRunner,
    type RunnerTarget
} from "@/lib/github-runners";
import {
    CI_BACKEND_CONCURRENT_MOST,
    CI_GROUP_MODES,
    ciMembersSchema,
    cloudMinimum,
    classifyCiFailure,
    cooldownUntil,
    hostedPayers,
    orderMembers,
    parseBackendConfig,
    renderJobGuard,
    runnerName,
    RUNNER_JOB_LIVE_STATES,
    RUNNER_JOB_MAX_MINUTES,
    type CiBackendConfig,
    type CiFailure,
    type CiGroupMember,
    type CiGroupMode,
    type CiMemberState,
    type CiProvider
} from "@polaris/core";
import { circleciConfigPublished } from "./circleci-published";
import { readRepoJobs } from "./demand";
import {
    cloudCapped,
    cloudConfig,
    cloudFailure,
    cloudRunState,
    cloudUsage,
    CloudCapped,
    destroyCloudRunner,
    startCloudRunner
} from "./cloud";
import { coolHosted } from "./hosted-jobs";
import { publishHosted } from "../ci-repos";
import { githubMinutes } from "./github-usage";
import { hostedRunning, setHostedNext } from "./hosted-state";
import { CiProviderError } from "./http";
import { recordSighting } from "./sightings";
import { renderBootstrap, sealPayload } from "./payload";
import { backendKey, backendMinutes, backendToken, driverFor, monthStart } from "./store";

const MINUTE = 60_000;
/** A runner that has not reached GitHub by now is not coming. */
export const START_DEADLINE_MS = 6 * MINUTE;
/** A rented machine is created and prepared before its runner starts. */
export const CLOUD_START_DEADLINE_MS = 12 * MINUTE;
/** A runner online this long without a job was started for work that went
 *  elsewhere. */
export const IDLE_DEADLINE_MS = 4 * MINUTE;
/** How often one repository's jobs are read. */
const DEMAND_EVERY_MS = 25_000;
/** Repositories read in one pass, the longest unread first, so a pool serving
 *  many does not spend the connection's rate limit on one screenful. */
const DEMAND_PER_PASS = 10;

export interface GroupedTarget {
    readonly id: string;
    readonly key: string;
    readonly kind: "repo" | "org";
    readonly owner: string;
    readonly repo: string | null;
    readonly visibility: string | null;
}

export interface GroupedPool {
    readonly id: string;
    readonly name: string;
    readonly labels: string;
    readonly maxConcurrent: number;
    readonly backendGroupId: string | null;
}

/** What the reconciler lends: the pool's own machine. */
export interface OwnMachine<Target> {
    /** Settle the runners on the machine; returns how many still hold a slot. */
    settle(): Promise<number>;
    /** Start one runner for this repository on the machine. */
    start(target: Target): Promise<void>;
}

const lastRead = new Map<string, number>();

const backendRows = (ids: string[]) =>
    prisma.ciBackend.findMany({
        where: { id: { in: ids } },
        include: { connection: { select: { label: true } } }
    });
type Backend = Awaited<ReturnType<typeof backendRows>>[number];

function configOf(backend: Backend): CiBackendConfig {
    const config = parseBackendConfig(backend.provider as CiProvider, backend.config);
    if (!config) throw new CiProviderError("setup", null, "This backend's settings no longer read");
    return config;
}

async function cool(backendId: string, failure: CiFailure): Promise<void> {
    await prisma.ciBackend.update({
        where: { id: backendId },
        data: {
            lastFailure: failure,
            cooldownUntil: new Date(cooldownUntil(failure, Date.now())),
            // A refused token or a broken setup needs a person, not another try.
            ...(failure === "credentials" ? { readyAt: null } : {})
        }
    });
}

/**
 * Follow every provider-booted runner of a pool to its end. Runs for any pool
 * that has one, grouped or not, so taking a group off a pool strands nothing.
 */
export async function settleRemoteRunners(
    jobs: readonly {
        id: string;
        name: string;
        state: string;
        backendId: string | null;
        externalId: string | null;
        vmRegion: string | null;
        githubRunnerId: number | null;
        targetOwner: string;
        targetRepo: string | null;
        startedAt: Date;
        busyAt: Date | null;
    }[],
    serving: ReadonlySet<string>,
    now = Date.now()
): Promise<void> {
    const remote = jobs.filter((job) => job.backendId);
    if (remote.length === 0) return;
    const backends = new Map((await backendRows(remote.map((job) => job.backendId!))).map((row) => [row.id, row]));
    const listings = new Map<string, Map<string, GithubRunner>>();

    for (const job of remote) {
        const target: RunnerTarget = {
            scope: job.targetRepo ? "repo" : "org",
            owner: job.targetOwner,
            repo: job.targetRepo ?? undefined
        };
        const key = targetKey(job.targetOwner, job.targetRepo);
        let runners = listings.get(key);
        if (!runners) {
            runners = new Map((await listGithubRunners(target)).map((runner) => [runner.name, runner]));
            listings.set(key, runners);
        }
        const registration = runners.get(job.name);
        const backend = backends.get(job.backendId!);
        const age = now - job.startedAt.getTime();
        const cloud = backend?.provider === "cloud";
        const startDeadline = cloud ? CLOUD_START_DEADLINE_MS : START_DEADLINE_MS;

        const provider = async () => {
            if (!backend?.connectionId || !job.externalId) return null;
            const input = {
                token: await backendToken(backend.connectionId),
                config: configOf(backend),
                externalId: job.externalId
            };
            return { driver: driverFor(backend.provider as CiProvider), input };
        };
        const finish = async (state: "finished" | "failed", error: string | null, stop: boolean) => {
            // A machine is billed until destroyed, however its job ended.
            if (cloud) await destroyCloudRunner(backend, job);
            else if (stop) {
                const held = await provider().catch(() => null);
                await held?.driver.cancel(held.input).catch(() => undefined);
            }
            if (registration) await deleteGithubRunner(target, registration.id).catch(() => undefined);
            await prisma.runnerJob.update({
                where: { id: job.id },
                data: { state, error, finishedAt: new Date(now) }
            });
        };

        if (!serving.has(key)) {
            await finish("finished", "The pool no longer serves this repository.", true);
            continue;
        }
        const lifetime = cloud ? cloudConfig(backend).lifetimeMinutes : RUNNER_JOB_MAX_MINUTES;
        if (age > lifetime * MINUTE) {
            await finish("finished", "The job ran past the longest a runner may be held.", true);
            continue;
        }
        // An ephemeral registration is listed from the moment it is minted, so one
        // that has gone has taken its job and finished.
        if (!registration) {
            await finish("finished", null, false);
            continue;
        }
        if (registration.status === "online") {
            const state = registration.busy ? "busy" : "idle";
            if (state === "idle" && !job.busyAt && age > startDeadline + IDLE_DEADLINE_MS) {
                await finish("finished", null, true);
            } else if (state !== job.state) {
                await prisma.runnerJob.update({
                    where: { id: job.id },
                    data: { state, ...(state === "busy" && !job.busyAt ? { busyAt: new Date(now) } : {}) }
                });
            }
            continue;
        }

        let run = null;
        if (cloud) {
            const { externalId, vmRegion, startedAt } = job;
            if (externalId) {
                run = await cloudRunState(backend, { externalId, vmRegion, startedAt }, now).catch(() => null);
            }
        } else {
            const held = await provider().catch(() => null);
            run = held ? await held.driver.state(held.input).catch(() => null) : null;
        }
        const over = run?.phase === "failed" || run?.phase === "done";
        if (job.state !== "starting") {
            if (over) await finish("finished", null, false);
            continue;
        }
        if (over || age > startDeadline) {
            const failure =
                run?.phase === "failed" && classifyCiFailure(400, run.detail ?? "") === "quota" ? "quota" : "start";
            if (backend) await cool(backend.id, failure);
            await finish("failed", run?.detail ?? "The provider did not start the runner in time", !over);
        }
    }
}

/** How each member of the group stands right now. */
async function memberStates(
    pool: GroupedPool,
    members: readonly CiGroupMember[],
    hasSecrets: boolean,
    target: GroupedTarget
): Promise<{ states: CiMemberState[]; backends: Map<string, Backend> }> {
    const ids = members.flatMap((member) => (member.kind === "backend" ? [member.id] : []));
    const backends = new Map((await backendRows(ids)).map((row) => [row.id, row]));
    const minutes = await backendMinutes(ids);
    const running = await prisma.runnerJob.groupBy({
        by: ["backendId"],
        where: { backendId: { in: ids }, state: { in: [...RUNNER_JOB_LIVE_STATES] } },
        _count: { _all: true }
    });
    const inFlight = new Map(running.map((row) => [row.backendId!, row._count._all]));
    const clouds = [...backends.values()].filter((backend) => backend.provider === "cloud");
    const rented = await cloudUsage(clouds, monthStart());
    const own = await prisma.runnerJob.count({
        where: { poolId: pool.id, backendId: null, state: { in: [...RUNNER_JOB_LIVE_STATES] } }
    });

    const github = [...backends.values()].filter((backend) => backend.provider === "github");
    const payers = new Map(
        hostedPayers(
            github.map((backend) => ({ id: backend.id, login: backend.connection!.label })),
            target.owner
        ).map((payer) => [payer.id, payer.login])
    );
    // An account's cap counts only for the repositories it pays for.
    const used = new Map<string, number>();
    for (const backend of github) {
        const login = payers.get(backend.id);
        if (backend.monthlyMinutes === null || login?.toLowerCase() !== target.owner.toLowerCase()) continue;
        const token = await backendToken(backend.connectionId!).catch(() => null);
        used.set(backend.id, token ? ((await githubMinutes(login, token)) ?? 0) : 0);
    }

    const states = await Promise.all(members.map(async (member): Promise<CiMemberState> => {
        if (member.kind === "own") {
            return {
                member,
                ready: true,
                inFlight: own,
                capacity: pool.maxConcurrent,
                minutesUsed: 0,
                monthlyMinutes: null,
                cooldownUntil: null
            };
        }
        const backend = backends.get(member.id);
        if (backend?.provider === "cloud") {
            const usage = rented.get(member.id)!;
            const config = cloudConfig(backend);
            return {
                member,
                ready: Boolean(backend.readyAt) && !hasSecrets,
                inFlight: usage.running,
                capacity: config.maxVms,
                minutesUsed: usage.minutes,
                monthlyMinutes: backend.monthlyMinutes,
                capped: cloudCapped(usage, config),
                cooldownUntil: backend.cooldownUntil?.getTime() ?? null
            };
        }
        if (backend?.provider === "github") {
            return {
                member,
                ready: Boolean(backend.readyAt) && !hasSecrets && payers.has(member.id),
                inFlight: hostedRunning(target.key),
                capacity: CI_BACKEND_CONCURRENT_MOST,
                minutesUsed: used.get(member.id) ?? 0,
                monthlyMinutes: used.has(member.id) ? backend.monthlyMinutes : null,
                cooldownUntil: backend.cooldownUntil?.getTime() ?? null
            };
        }
        return {
            member,
            // The pool's own secrets stay on the pool's own machine: they are not
            // handed to a third party.
            // CircleCI waits, without failing, for the tag this build reads.
            ready:
                Boolean(backend?.readyAt) &&
                !hasSecrets &&
                (backend?.provider !== "circleci" || (await circleciConfigPublished())),
            inFlight: inFlight.get(member.id) ?? 0,
            capacity: CI_BACKEND_CONCURRENT_MOST,
            minutesUsed: minutes.get(member.id) ?? 0,
            monthlyMinutes: backend?.monthlyMinutes ?? null,
            cooldownUntil: backend?.cooldownUntil?.getTime() ?? null
        };
    }));
    return { states, backends };
}

/** Mint a registration and boot it at the provider. Throws a CiProviderError when
 *  the provider refuses, having taken the registration back. */
async function startRemote(pool: GroupedPool, target: GroupedTarget, backend: Backend): Promise<void> {
    const cloud = backend.provider === "cloud";
    const config = cloud ? null : configOf(backend);
    // Rented machines are x64 only.
    const arm =
        config !== null &&
        ("arch" in config
            ? config.arch === "arm64"
            : "resourceClass" in config && config.resourceClass.startsWith("arm"));
    const release = await resolveRunnerRelease(arm ? "linux-arm64" : "linux-x64");
    const token = cloud ? "" : await backendToken(backend.connectionId!);
    const policy = await policyFor(pool.id, target.key);
    const guard = renderJobGuard({ policy, visibility: visibilityOf(target.visibility) });
    const scope: RunnerTarget = { scope: target.kind, owner: target.owner, repo: target.repo ?? undefined };

    const name = runnerName(pool.name, randomUUID());
    const job = await prisma.runnerJob.create({
        data: {
            poolId: pool.id,
            backendId: backend.id,
            name,
            isolation: backend.provider,
            state: "starting",
            targetOwner: target.owner,
            targetRepo: target.repo
        },
        select: { id: true }
    });
    let runnerId: number | null = null;
    try {
        const jit = await createRunnerJitConfig(scope, { name, labels: parseLabels(pool.labels) });
        runnerId = jit.runnerId;
        await prisma.runnerJob.update({ where: { id: job.id }, data: { githubRunnerId: runnerId } });
        const bootstrap = renderBootstrap({ jitConfig: jit.encodedConfig, guard, release });
        if (!config) {
            const minimum = cloudMinimum(parseLabels(pool.labels));
            await startCloudRunner({ backend, jobId: job.id, name, bootstrap, minimum, since: monthStart() });
        } else {
            const sealed = sealPayload(bootstrap, backendKey(backend));
            const run = await driverFor(backend.provider as CiProvider).start({ token, config, sealed });
            await prisma.runnerJob.update({
                where: { id: job.id },
                data: { externalId: run.externalId, externalUrl: run.externalUrl }
            });
        }
    } catch (caught) {
        if (runnerId !== null) await deleteGithubRunner(scope, runnerId).catch(() => undefined);
        await prisma.runnerJob.update({
            where: { id: job.id },
            data: {
                state: "failed",
                finishedAt: new Date(),
                error: caught instanceof Error ? caught.message : "The provider did not take the job"
            }
        });
        throw caught;
    }
}

/**
 * One pass over a grouped pool: place what is queued on the best member there is,
 * moving on to the next when one refuses. Returns the note the pool shows.
 */
export async function placeGroupedJobs<Target extends GroupedTarget>(
    pool: GroupedPool,
    targets: readonly Target[],
    blocked: ReadonlyMap<string, string | null>,
    own: OwnMachine<Target>,
    now = Date.now()
): Promise<string | null> {
    const group = await prisma.ciBackendGroup.findUnique({ where: { id: pool.backendGroupId! } });
    const members = ciMembersSchema.safeParse(group?.members);
    if (!group || !members.success) return "This pool's group can no longer be read.";
    const mode: CiGroupMode = CI_GROUP_MODES.find((entry) => entry === group.mode) ?? "fallback";

    // The machine being off must not stop the other members from taking the work,
    // nor mark the pool down while they can: it is only said when nothing could.
    let note: string | null = null;
    let machineError: string | null = null;
    await own.settle().catch((caught: unknown) => {
        machineError = caught instanceof Error ? caught.message : "This machine cannot be reached";
    });

    let turn = group.turn;
    const readAt = (target: Target) => lastRead.get(`${pool.id}:${target.key}`) ?? 0;
    const due = targets
        .filter((target) => target.kind === "repo" && target.repo && !blocked.get(target.key))
        .filter((target) => now - readAt(target) >= DEMAND_EVERY_MS)
        .sort((a, b) => readAt(a) - readAt(b))
        .slice(0, DEMAND_PER_PASS);
    for (const target of due) {
        lastRead.set(`${pool.id}:${target.key}`, now);
        const jobs = await readRepoJobs(target.owner, target.repo!, parseLabels(pool.labels));
        if (!jobs) continue;
        for (const taken of jobs.taken) await recordSighting(taken);
        await prisma.runnerPoolTarget.update({
            where: { id: target.id },
            data: { queued: jobs.queued, queuedAt: new Date(now) }
        });

        // A runner started and not yet given work is already spoken for.
        const waiting = await prisma.runnerJob.count({
            where: {
                poolId: pool.id,
                targetOwner: target.owner,
                targetRepo: target.repo,
                state: { in: ["starting", "idle"] }
            }
        });
        const hasSecrets =
            Object.keys(
                await secretsForTarget(pool.id, target.key, { allowed: (await policyFor(pool.id, target.key)).secrets })
            ).length > 0;

        if (jobs.starved) await coolHosted(target.key, now);
        // What the pick step should answer for this repository's next run.
        const view = await memberStates(pool, members.data, hasSecrets, target);
        const [first] = orderMembers(mode, view.states, turn, now);
        const hosted = first?.member.kind === "backend" && view.backends.get(first.member.id)?.provider === "github";
        if (setHostedNext(target.key, hosted)) await publishHosted(target.key).catch(() => undefined);

        for (let need = jobs.queued - waiting; need > 0; need -= 1) {
            const { states, backends } = await memberStates(pool, members.data, hasSecrets, target);
            let placed = false;
            // A job already queued for Polaris' label cannot move to GitHub's
            // machines: only the pick step sends work there.
            const bootable = orderMembers(mode, states, turn, now).filter(
                (state) => state.member.kind === "own" || backends.get(state.member.id)?.provider !== "github"
            );
            for (const candidate of bootable) {
                try {
                    if (candidate.member.kind === "own") await own.start(target);
                    else await startRemote(pool, target, backends.get(candidate.member.id)!);
                    placed = true;
                    break;
                } catch (caught) {
                    if (caught instanceof CloudCapped) continue;
                    if (candidate.member.kind === "backend") {
                        const cloud = backends.get(candidate.member.id)!.provider === "cloud";
                        const failure = caught instanceof CiProviderError ? caught.failure : "start";
                        await cool(candidate.member.id, cloud ? cloudFailure(caught) : failure);
                    } else {
                        machineError = caught instanceof Error ? caught.message : "This machine did not start the runner";
                    }
                }
            }
            if (!placed) {
                note = machineError ?? "Jobs are waiting and no member of the group can take them right now.";
                break;
            }
            turn += 1;
        }
    }
    if (turn !== group.turn) await prisma.ciBackendGroup.update({ where: { id: group.id }, data: { turn: { increment: turn - group.turn } } });
    return note;
}
