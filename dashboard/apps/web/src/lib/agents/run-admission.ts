/**
 * Whether the machine Polaris runs on can take one more agent run.
 *
 * A run on this machine shares it with the dashboard, the database and every
 * deployed app, so a burst of pull requests must wait its turn rather than start
 * all at once and take Polaris down with it. A run that has to wait stays
 * "queued" and is started here when there is room. The queue lives in this
 * process: a restart drops it, and the stale sweep closes those rows.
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
/** A run is over after an hour by the runtime's own ceiling; an older row is stale. */
/** Load per core, or share of memory left, past which running runs are stopped. */
const CRITICAL_LOAD_PER_CORE = 1.5;
const CRITICAL_FREE_SHARE = 0.1;
/** A run is over after an hour by the runtime's own ceiling; an older row is stale. */
const RUN_CEILING_MS = 60 * 60 * 1000;
const POLL_MS = 15_000;
const MAX_WAIT_MS = 2 * 60 * 60 * 1000;

let starting = 0;
let tail: Promise<void> = Promise.resolve();
let waiting = 0;

async function hasRoom(): Promise<boolean> {
    const running = await Promise.resolve()
        .then(() =>
            prisma.agentRun.count({
                where: {
                    execution: "server",
                    state: "running",
                    startedAt: { gt: new Date(Date.now() - RUN_CEILING_MS) }
                }
            })
        )
        .catch(() => 0);
    const active = running + starting;
    // One run always goes through on an idle queue, however small the machine.
    if (active === 0) return true;
    return (
        active < Math.floor(totalmem() / MEMORY_PER_RUN) &&
        freemem() >= Math.min(MIN_FREE, totalmem() * MIN_FREE_SHARE) &&
        loadavg()[0]! < availableParallelism() * MAX_LOAD_PER_CORE
    );
}

async function launch(start: () => Promise<void>): Promise<void> {
    starting += 1;
    try {
        await start();
    } finally {
        starting -= 1;
    }
}

/**
 * Start a run now if there is room, and otherwise later in its turn.
 *
 * Returns once it has started or been queued. A failure of an immediate start is
 * thrown to the caller; a queued one is handed to `onError`.
 */
export async function admitRun(
    runId: string,
    start: () => Promise<void>,
    onError: (error: unknown) => Promise<void>
): Promise<void> {
    if (waiting === 0 && (await hasRoom())) return launch(start);
    waiting += 1;
    tail = tail.then(async () => {
        try {
            const deadline = Date.now() + MAX_WAIT_MS;
            while (!(await hasRoom())) {
                if (Date.now() > deadline) {
                    // i18n-ignore stored with the run and said in the reader's words by lib/agents/words.ts
                    throw new Error("The server stayed too busy to start this run.");
                }
                await new Promise((resolve) => setTimeout(resolve, POLL_MS));
            }
            const run = await prisma.agentRun.findUnique({ where: { id: runId }, select: { state: true } });
            if (run?.state === "queued") await launch(start);
        } catch (error) {
            await onError(error).catch((failure) => console.error("polaris: could not close a queued run:", failure));
        } finally {
            waiting -= 1;
        }
    });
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
