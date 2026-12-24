/**
 * Whether the machine Polaris runs on can take one more agent run.
 *
 * A run on this machine shares it with the dashboard, the database and every
 * deployed app, so a burst of pull requests must wait its turn rather than start
 * all at once and take Polaris down with it.
 */

import { prisma } from "@polaris/db";
import { availableParallelism, loadavg, freemem, totalmem } from "node:os";

const GB = 1024 ** 3;
/** Memory one run is budgeted on this machine. */
const MEMORY_PER_RUN = 8 * GB;
/** Free memory a run needs before it starts, at most this share of the machine. */
const MIN_FREE = 6 * GB;
const MIN_FREE_SHARE = 0.3;
/** Load per core above which nothing new starts. */
const MAX_LOAD_PER_CORE = 0.75;
/** Load per core, or share of memory left, past which running runs are stopped. */
const CRITICAL_LOAD_PER_CORE = 1.5;
const CRITICAL_FREE_SHARE = 0.1;
/** A run is over after an hour by the runtime's own ceiling; an older row is stale. */
const RUN_CEILING_MS = 60 * 60 * 1000;

/**
 * Whether one more run fits beside the `active` ones already holding a slot.
 * The slot queue (server-run-slots.ts) asks this before it claims a run, so a
 * run that has to wait stays queued in the database and is started on a later
 * pass, which a restart does not lose.
 */
export function machineHasRoom(active: number): boolean {
    // One run always goes through on an idle queue, however small the machine.
    if (active === 0) return true;
    return (
        active < Math.floor(totalmem() / MEMORY_PER_RUN) &&
        freemem() >= Math.min(MIN_FREE, totalmem() * MIN_FREE_SHARE) &&
        loadavg()[0]! < availableParallelism() * MAX_LOAD_PER_CORE
    );
}

/**
 * Take load off a machine that is already drowning: the newest run on it is
 * stopped, one each pass until there is room to breathe. Only Polaris's own
 * agent runs are ever stopped - never an app or a game server somebody deployed.
 */
export async function relieveHost(): Promise<number> {
    const drowning =
        loadavg()[0]! > availableParallelism() * CRITICAL_LOAD_PER_CORE ||
        freemem() < totalmem() * CRITICAL_FREE_SHARE;
    if (!drowning) return 0;
    const run = await prisma.agentRun.findFirst({
        where: {
            execution: "server",
            state: "running",
            startedAt: { gt: new Date(Date.now() - RUN_CEILING_MS) }
        },
        orderBy: { startedAt: "desc" },
        select: { id: true }
    });
    if (!run) return 0;
    const { stopServerRun } = await import("@/lib/agents/agent-server-executor");
    const { finishAgentRun } = await import("@/lib/agents/agent-run-service");
    await stopServerRun(run.id);
    // i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
    const error = "Polaris stopped this run because the server was running out of resources.";
    // Closing it is what tells the account, through the failed run notice.
    await finishAgentRun(run.id, { state: "failed", error });
    return 1;
}
