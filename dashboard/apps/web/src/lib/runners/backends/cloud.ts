/**
 * One-job virtual machines at a cloud account: renting one, watching it, and
 * making sure it is destroyed.
 *
 * A machine costs money for as long as it exists, so removing it never rests on
 * one path. It is destroyed when its job ends; it powers itself off after the
 * job or at its longest lifetime; and a sweep asks the provider for every
 * machine carrying this Polaris' tag and destroys whichever no live job holds.
 * The sweep reads the provider rather than the database, so a machine whose row
 * was lost is found too.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { createHmac } from "node:crypto";
import { CiProviderError } from "./http";
import { loadEnv } from "@polaris/config";
import type { CiRunState } from "./driver";
import type { RunnerCompute } from "@/lib/app-extensions/types";
import { appRunnerCompute } from "@/lib/app-extensions/registry";
import {
    classifyCiFailure,
    cloudRunnerConfigSchema,
    vmCost,
    RUNNER_JOB_LIVE_STATES,
    type CiFailure,
    type CloudRunnerConfig
} from "@polaris/core";

const MINUTE = 60_000;
const SWEEP_EVERY_MS = 2 * MINUTE;
/** A row this new may still be waiting for its provider to list the machine. */
const LISTING_LAG_MS = 2 * MINUTE;
/** A bound on the rows one month's spend is added up from. */
const ROWS_MOST = 50_000;

export interface CloudBackend {
    readonly id: string;
    readonly ownerId: string;
    readonly cloudAccountId: string | null;
    readonly config: unknown;
}

export interface CloudUsage {
    /** Machines not yet confirmed gone. */
    running: number;
    minutes: number;
    /** At most what this month's machines cost so far. */
    spent: number;
    /** `spent`, with every running machine counted to its longest lifetime. */
    committed: number;
    /** The latest machine's hourly price and currency; null when unpublished. */
    hourly: number | null;
    currency: string | null;
}

/** A spending cap with no room left. Not the provider's refusal, so it is not
 *  cooled down: running machines ending may make room again. */
export class CloudCapped extends CiProviderError {
    public constructor() {
        super("quota", null, "The monthly spending cap of this account leaves no room for another machine");
    }
}

export async function cloudCompute(): Promise<RunnerCompute> {
    const compute = await appRunnerCompute();
    if (!compute) throw new CiProviderError("setup", null, "Cloud accounts are not available on this Polaris");
    return compute;
}

export function cloudConfig(backend: Pick<CloudBackend, "config">): CloudRunnerConfig {
    const parsed = cloudRunnerConfigSchema.safeParse(backend.config);
    if (!parsed.success) throw new CiProviderError("setup", null, "This account's settings no longer read");
    return parsed.data;
}

function accountOf(backend: CloudBackend): string {
    if (!backend.cloudAccountId) throw new CiProviderError("setup", null, "This account has to be set up again");
    return backend.cloudAccountId;
}

/** What marks this Polaris' machines, so two installations sharing a cloud
 *  account never destroy each other's. */
export function cloudTag(): string {
    const digest = createHmac("sha256", loadEnv().POLARIS_MASTER_KEY).update("polaris-runner-instance").digest("hex");
    return `p${digest.slice(0, 12)}`;
}

/** The first-boot script of a runner machine around the runner's own start
 *  script. The registration in it is good for one job and nothing else. */
export function cloudUserData(bootstrap: string, lifetimeMinutes: number): string {
    return `#!/bin/bash
# Polaris: run one GitHub Actions job, then power off.
shutdown -h +${Math.trunc(lifetimeMinutes)}
trap 'shutdown -h now' EXIT
export HOME=/root
export DEBIAN_FRONTEND=noninteractive
(apt-get update -q && apt-get install -y -q curl ca-certificates sudo git docker.io) >/dev/null 2>&1 || true
(
${bootstrap})
`;
}

/** A provider's refusal as the reason the group reads. */
export function cloudFailure(caught: unknown): CiFailure {
    if (caught instanceof CiProviderError) return caught.failure;
    const status = (caught as { status?: unknown } | null)?.status;
    const message = caught instanceof Error ? caught.message : "";
    // Server limits and sold-out sizes pass on their own, and several providers
    // answer them with 403.
    if (status !== 401 && /limit|quota|capacity|unavailable/i.test(message)) return "start";
    return classifyCiFailure(typeof status === "number" ? status : null, message);
}

export async function cloudUsage(
    backends: readonly CloudBackend[],
    since: Date,
    now = Date.now()
): Promise<Map<string, CloudUsage>> {
    const usage = new Map<string, CloudUsage>(
        backends.map((backend) => [
            backend.id,
            { running: 0, minutes: 0, spent: 0, committed: 0, hourly: null, currency: null }
        ])
    );
    if (backends.length === 0) return usage;
    const lifetimes = new Map(
        backends.map((backend) => {
            const parsed = cloudRunnerConfigSchema.safeParse(backend.config);
            return [backend.id, parsed.success ? parsed.data.lifetimeMinutes : 0];
        })
    );
    const rows = await prisma.runnerJob.findMany({
        where: {
            backendId: { in: backends.map((backend) => backend.id) },
            OR: [{ startedAt: { gte: since } }, { vmDestroyedAt: null }]
        },
        select: {
            backendId: true,
            externalId: true,
            startedAt: true,
            vmDestroyedAt: true,
            vmHourlyPrice: true,
            vmCurrency: true
        },
        orderBy: { startedAt: "asc" },
        take: ROWS_MOST
    });
    for (const row of rows) {
        const held = usage.get(row.backendId!);
        if (!held) continue;
        if (!row.vmDestroyedAt) held.running += 1;
        // Nothing was rented for a row with no machine.
        if (!row.externalId) continue;
        const from = row.startedAt.getTime();
        const to = row.vmDestroyedAt?.getTime() ?? now;
        held.minutes += Math.max(1, Math.ceil((to - from) / MINUTE));
        if (row.vmHourlyPrice === null) continue;
        held.hourly = row.vmHourlyPrice;
        held.currency = row.vmCurrency;
        held.spent += vmCost(row.vmHourlyPrice, from, to);
        const end = row.vmDestroyedAt ? to : Math.max(to, from + lifetimes.get(row.backendId!)! * MINUTE);
        held.committed += vmCost(row.vmHourlyPrice, from, end);
    }
    return usage;
}

/** Whether one more machine like the last one would pass the cap. */
export function cloudCapped(usage: CloudUsage, config: CloudRunnerConfig): boolean {
    if (usage.committed >= config.spendCap) return true;
    if (usage.hourly === null) return false;
    return usage.committed + vmCost(usage.hourly, 0, config.lifetimeMinutes * MINUTE) > config.spendCap;
}

/** Rent the machine of one job row. Refuses, renting nothing, over the cap. */
export async function startCloudRunner(input: {
    backend: CloudBackend;
    jobId: string;
    name: string;
    bootstrap: string;
    minimum: { cpus: number; memoryGb: number };
    since: Date;
}): Promise<void> {
    const { backend, jobId } = input;
    const config = cloudConfig(backend);
    const compute = await cloudCompute();
    const held = (await cloudUsage([backend], input.since)).get(backend.id)!;
    await prisma.runnerJob.update({ where: { id: jobId }, data: { vmRegion: config.region } });
    try {
        const machine = await compute.create(backend.ownerId, accountOf(backend), {
            name: input.name,
            region: config.region,
            size: config.size,
            minimum: input.minimum,
            userData: cloudUserData(input.bootstrap, config.lifetimeMinutes),
            tag: cloudTag(),
            admit: (price) => {
                if (price === null) return;
                const next = vmCost(price, 0, config.lifetimeMinutes * MINUTE);
                if (held.committed + next > config.spendCap) throw new CloudCapped();
            }
        });
        await prisma.runnerJob.update({
            where: { id: jobId },
            data: { externalId: machine.id, vmHourlyPrice: machine.priceHourly, vmCurrency: machine.currency }
        });
    } catch (caught) {
        const status = (caught as { status?: unknown }).status;
        // A plain refusal rented nothing. Anything else may have, so the row
        // stays open for the sweep to look.
        if (caught instanceof CloudCapped || (typeof status === "number" && status >= 400 && status < 500)) {
            await prisma.runnerJob.update({ where: { id: jobId }, data: { vmDestroyedAt: new Date() } });
        }
        throw caught;
    }
}

export async function cloudRunState(
    backend: CloudBackend,
    job: { externalId: string; vmRegion: string | null; startedAt: Date },
    now = Date.now()
): Promise<CiRunState> {
    const compute = await cloudCompute();
    const status = await compute.status(accountOf(backend), { id: job.externalId, region: job.vmRegion ?? "" });
    // A provider may not list a machine it has only just accepted.
    if (status === null && now - job.startedAt.getTime() < LISTING_LAG_MS) return { phase: "pending" };
    if (status === null || status === "failed") return { phase: "failed", detail: "The machine is gone or failed" };
    if (status === "off") return { phase: "done" };
    return { phase: "pending" };
}

/** Destroy one job's machine now. A failure is left to the sweep. */
export async function destroyCloudRunner(
    backend: CloudBackend,
    job: { id: string; externalId: string | null; vmRegion: string | null }
): Promise<void> {
    if (!job.externalId) return;
    try {
        const compute = await cloudCompute();
        await compute.destroy(accountOf(backend), { id: job.externalId, region: job.vmRegion ?? "" });
        await prisma.runnerJob.update({ where: { id: job.id }, data: { vmDestroyedAt: new Date() } });
    } catch (error) {
        console.error("polaris: could not destroy a runner machine, the sweep retries:", error);
    }
}

/**
 * Destroy every tagged machine at one account that no live job holds, and close
 * the rows whose machine is gone. `drain` destroys this account's machines
 * whatever their jobs say. False when something is left.
 */
export async function sweepCloudBackend(backend: CloudBackend, drain = false, now = Date.now()): Promise<boolean> {
    const compute = await cloudCompute();
    const accountId = accountOf(backend);
    const config = cloudConfig(backend);
    const open = await prisma.runnerJob.findMany({
        where: { backendId: backend.id, vmDestroyedAt: null },
        select: { id: true, name: true, state: true, startedAt: true, vmRegion: true }
    });
    const regions = [...new Set([config.region, ...open.flatMap((row) => row.vmRegion ?? [])])];
    const machines = await compute.list(accountId, cloudTag(), regions);
    // Looked up across every account: the same provider account can be connected
    // twice, and each connection lists the other's machines.
    const live = await prisma.runnerJob.findMany({
        where: {
            name: { in: machines.map((machine) => machine.name) },
            state: { in: [...RUNNER_JOB_LIVE_STATES] }
        },
        select: { name: true, startedAt: true, backendId: true, backend: { select: { config: true } } }
    });
    const keep = new Set(
        live
            .filter((row) => !(drain && row.backendId === backend.id))
            .filter((row) => {
                const parsed = cloudRunnerConfigSchema.safeParse(row.backend?.config);
                return parsed.success && now - row.startedAt.getTime() < parsed.data.lifetimeMinutes * MINUTE;
            })
            .map((row) => row.name)
    );

    let clean = true;
    const left = new Set<string>();
    for (const machine of machines) {
        if (keep.has(machine.name)) {
            left.add(machine.name);
            continue;
        }
        try {
            await compute.destroy(accountId, { id: machine.id, region: machine.region });
        } catch (error) {
            clean = false;
            left.add(machine.name);
            console.error("polaris: could not destroy an orphaned runner machine:", error);
        }
    }

    const gone = open.filter(
        (row) =>
            !left.has(row.name) &&
            (drain ||
                (!(RUNNER_JOB_LIVE_STATES as readonly string[]).includes(row.state) &&
                    now - row.startedAt.getTime() > LISTING_LAG_MS) ||
                machines.some((machine) => machine.name === row.name))
    );
    if (gone.length > 0) {
        await prisma.runnerJob.updateMany({
            where: { id: { in: gone.map((row) => row.id) } },
            data: { vmDestroyedAt: new Date(now) }
        });
        await prisma.runnerJob.updateMany({
            where: { id: { in: gone.map((row) => row.id) }, state: { in: [...RUNNER_JOB_LIVE_STATES] } },
            data: { state: "finished", finishedAt: new Date(now) }
        });
    }
    return clean;
}

let sweptAt = 0;

/** The sweep the reconciler runs, over every cloud account in use. */
export async function sweepCloudRunners(now = Date.now()): Promise<void> {
    if (now - sweptAt < SWEEP_EVERY_MS) return;
    sweptAt = now;
    const backends = await prisma.ciBackend.findMany({
        where: { provider: "cloud" },
        select: { id: true, ownerId: true, cloudAccountId: true, config: true }
    });
    for (const backend of backends) {
        await sweepCloudBackend(backend, false, now).catch((error: unknown) =>
            console.error("polaris: could not sweep runner machines:", error)
        );
    }
}
