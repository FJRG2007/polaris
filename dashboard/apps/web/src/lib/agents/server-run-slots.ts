/**
 * How many server runs happen at once, and the order the rest wait in.
 *
 * A server run is a whole checkout plus an agent on the machine Polaris itself
 * runs on. Every pull request opened or pushed used to start one at once, so a
 * handful of pushes put five or six of them on the box together: the load went
 * past fifty, the dashboard stopped answering, and the model's plan refused the
 * burst as rate limiting. A run past the limit now stays `queued` in the
 * database - which is the queue, so a restart loses nothing - and starts when
 * one ends.
 */

import { prisma } from "@polaris/db";
import { AGENT_TRIGGERS } from "@polaris/core";
import { pauseStops, readAgentPause } from "@/lib/agents/agent-pause";
import { machineHasRoom } from "@/lib/agents/run-admission";
import { START_TIMEOUT_MS } from "@/lib/agents/session-start-deadline";
import { finishAgentRun, isRunOpen, issueRunToken } from "@/lib/agents/agent-run-service";
import {
    containerNameFor,
    serverRunState,
    startServerRun,
    stopServerRun
} from "@/lib/agents/agent-server-executor";

/** Server runs on the box at once. */
export const MAX_SERVER_RUNS = 2;

/** How long a claimed run may go without a recorded container before its start
 *  is taken as interrupted. Longer than any start still going can take, with
 *  room to take its container down. */
export const LOST_CLAIM_MS = START_TIMEOUT_MS + 5 * 60 * 1000;

/** A run that holds a slot: claimed, whether or not its container is up yet. */
const OCCUPYING = {
    execution: "server",
    state: { in: ["queued", "running"] },
    startedAt: { not: null }
};

/** A run in the queue, not claimed yet. */
const WAITING = { execution: "server", state: "queued", startedAt: null };

/** The triggers a paused account still starts. */
const UNPAUSED_TRIGGERS = AGENT_TRIGGERS.filter((trigger) => !pauseStops(trigger));

/** The runs one pass claimed. Each start goes on after the pass and settles with
 *  why it failed, or null; it never rejects. */
export type SlotPass = ReadonlyMap<string, Promise<string | null>>;

const EMPTY: SlotPass = new Map();

let pass: Promise<SlotPass> = Promise.resolve(EMPTY);

/**
 * Start the oldest waiting server runs while there is room. One pass at a time
 * in this process, and claims are made under a database lock, so passes that
 * overlap anywhere cannot both fill the same slot; a call during a pass runs
 * again after it. The containers come up outside the pass, so a slow one holds
 * up neither the next pass nor whoever asked for this one.
 */
export function startWaitingServerRuns(): Promise<SlotPass> {
    pass = pass.catch(() => EMPTY).then(fillSlots);
    return pass;
}

/**
 * Settle claims whose start was interrupted, usually by a restart: a container
 * that came up is recorded on its run, and a run without one waits again.
 */
async function recoverLostClaims(): Promise<void> {
    const lost = await prisma.agentRun.findMany({
        where: {
            execution: "server",
            state: { in: ["queued", "running"] },
            containerId: null,
            startedAt: { lt: new Date(Date.now() - LOST_CLAIM_MS) }
        },
        orderBy: { startedAt: "asc" },
        take: 100,
        select: { id: true, state: true, startedAt: true }
    });
    for (const run of lost) {
        const container = await serverRunState(run.id);
        if (container === null) continue;
        const requeue = container === "gone" && run.state === "queued";
        await prisma.agentRun.updateMany({
            where: { id: run.id, state: run.state, containerId: null, startedAt: run.startedAt },
            data: requeue
                ? { startedAt: null }
                : { state: "running", containerId: containerNameFor(run.id) }
        });
    }
}

/** The owners with runs waiting whose automatic runs are paused, and since when. */
async function pausedOwners(): Promise<{ ownerId: string; since: Date }[]> {
    const owners = await prisma.agentRepo.findMany({
        where: { enabled: true, runs: { some: WAITING } },
        distinct: ["ownerId"],
        select: { ownerId: true }
    });
    const pauses = await Promise.all(owners.map((owner) => readAgentPause(owner.ownerId)));
    return owners.flatMap(({ ownerId }, index) => {
        const pause = pauses[index];
        return pause ? [{ ownerId, since: new Date(pause.since) }] : [];
    });
}

/**
 * Claim the oldest runs that fit. A run held back by its owner's pause or a
 * disabled repository keeps its place and does not block anybody else's.
 */
async function claimWaiting() {
    const paused = await pausedOwners();
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
            "SELECT pg_advisory_xact_lock(hashtext('polaris.agents.server-run-slots'))"
        );
        const occupying = await tx.agentRun.count({ where: OCCUPYING });
        // Under the cap, one more only while the machine has room for it; the
        // rest keep their place and a later pass starts them.
        let free = 0;
        while (occupying + free < MAX_SERVER_RUNS && machineHasRoom(occupying + free)) free += 1;
        if (free <= 0) return [];
        const waiting = await tx.agentRun.findMany({
            where: {
                ...WAITING,
                repo: { enabled: true },
                OR: [
                    { trigger: { in: UNPAUSED_TRIGGERS } },
                    { repo: { ownerId: { notIn: paused.map((owner) => owner.ownerId) } } },
                    // Only a run somebody pressed for is opened during a pause.
                    ...paused.map(({ ownerId, since }) => ({
                        repo: { ownerId },
                        createdAt: { gte: since }
                    }))
                ]
            },
            orderBy: { createdAt: "asc" },
            take: free,
            select: {
                id: true,
                repoId: true,
                prompt: true,
                repo: { select: { repoFullName: true } }
            }
        });
        const claimed: typeof waiting = [];
        for (const run of waiting) {
            const { count } = await tx.agentRun.updateMany({
                where: { ...WAITING, id: run.id },
                data: { startedAt: new Date() }
            });
            if (count === 1) claimed.push(run);
        }
        return claimed;
    });
}

type ClaimedRun = Awaited<ReturnType<typeof claimWaiting>>[number];

/** Start one claimed run. Answers why it failed, or null when it is up or was
 *  canceled on the way. */
async function startClaimed(run: ClaimedRun): Promise<string | null> {
    try {
        // A fresh token: the one minted when the row was opened went nowhere.
        const runToken = await issueRunToken(run.id);
        if (!(await isRunOpen(run.id))) return null;
        await startServerRun({
            runId: run.id,
            runToken,
            repoFullName: run.repo.repoFullName,
            prompt: run.prompt ?? ""
        });
        if (!(await isRunOpen(run.id))) await stopServerRun(run.id);
        return null;
    } catch (caught) {
        const message = caught instanceof Error ? caught.message : "The run could not be started";
        await stopServerRun(run.id);
        const closed = await finishAgentRun(run.id, { state: "failed", error: message });
        if (!closed) return null;
        await prisma.agentRepo
            .update({ where: { id: run.repoId }, data: { error: message } })
            .catch(() => undefined);
        return message;
    }
}

async function fillSlots(): Promise<SlotPass> {
    await recoverLostClaims().catch((error: unknown) => {
        console.error("[agent-runs] could not recover interrupted server runs:", error);
    });
    const claimed = await claimWaiting();
    return new Map(
        claimed.map((run) => [
            run.id,
            startClaimed(run).catch((error: unknown) => {
                console.error(`[agent-runs] could not close server run ${run.id}:`, error);
                return "The run could not be started";
            })
        ])
    );
}

/**
 * Cancel a server run, wherever its start has got to. Its container is taken
 * down before the slot is freed, and once more after: one that came up between
 * the two was started while the run still read as open.
 */
export async function cancelServerRun(runId: string, error: string): Promise<void> {
    await stopServerRun(runId);
    await finishAgentRun(runId, { state: "cancelled", error });
    await stopServerRun(runId);
}
