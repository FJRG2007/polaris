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
import { startServerRun } from "@/lib/agents/agent-server-executor";
import { finishAgentRun, issueRunToken } from "@/lib/agents/agent-run-service";

/** Server runs on the box at once. */
export const MAX_SERVER_RUNS = 2;

/** A run that holds a slot: claimed, whether or not its container is up yet. */
const OCCUPYING = { execution: "server", state: { in: ["queued", "running"] }, startedAt: { not: null } };

/** What one pass did: how many it started, and why the ones it could not failed. */
export interface SlotPass {
    started: number;
    failed: Record<string, string>;
}

const EMPTY: SlotPass = { started: 0, failed: {} };

let pass: Promise<SlotPass> = Promise.resolve(EMPTY);

/**
 * Start the oldest waiting server runs while there is room. One pass at a time
 * in this process, so two webhooks arriving together cannot both see a free
 * slot and fill it twice; a call during a pass runs again after it.
 */
export function startWaitingServerRuns(): Promise<SlotPass> {
    pass = pass.catch(() => EMPTY).then(fillSlots);
    return pass;
}

async function fillSlots(): Promise<SlotPass> {
    const busy = await prisma.agentRun.count({ where: OCCUPYING });
    const free = MAX_SERVER_RUNS - busy;
    if (free <= 0) return EMPTY;
    const waiting = await prisma.agentRun.findMany({
        where: { execution: "server", state: "queued", startedAt: null },
        orderBy: { createdAt: "asc" },
        take: free,
        select: { id: true, repoId: true, prompt: true, repo: { select: { repoFullName: true } } }
    });
    let started = 0;
    const failed: Record<string, string> = {};
    for (const run of waiting) {
        // Claimed before it starts, so the count above already sees it.
        const { count } = await prisma.agentRun.updateMany({
            where: { id: run.id, state: "queued", startedAt: null },
            data: { startedAt: new Date() }
        });
        if (count === 0) continue;
        try {
            // A fresh token: the one minted when the row was opened went nowhere.
            const runToken = await issueRunToken(run.id);
            await startServerRun({
                runId: run.id,
                runToken,
                repoFullName: run.repo.repoFullName,
                prompt: run.prompt ?? ""
            });
            started += 1;
        } catch (caught) {
            const message = caught instanceof Error ? caught.message : "The run could not be started";
            failed[run.id] = message;
            await finishAgentRun(run.id, { state: "failed", error: message });
            await prisma.agentRepo
                .update({ where: { id: run.repoId }, data: { error: message } })
                .catch(() => undefined);
        }
    }
    return { started, failed };
}
