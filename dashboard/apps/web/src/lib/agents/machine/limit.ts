/**
 * How long one session's machine may run, for an environment or for every
 * session. Off unless somebody sets it. The time it slept does not count.
 *
 * Its person is told before it ends, and it ends as Stop does: the work is
 * saved to the session's branch first. A turn in progress is given a while
 * longer to finish.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { stopSession } from "../session-runtime";
import { machineDb, type MachineRow } from "./db";
import { mostHours } from "./settings";
import { noticeMachineEnded, noticeMachineEnding } from "../agent-notices";

const HOUR_MS = 3_600_000;
export const WARN_BEFORE_MS = 15 * 60_000;
/** What a turn still working gets past the limit. */
export const TURN_GRACE_MS = 30 * 60_000;
const PAGE = 100;
const PAGES = 10;

export type LimitStep = "none" | "warn" | "stop";

/** What is due for one machine. Pure. */
export function limitStep(
    machine: Pick<MachineRow, "runFrom" | "pausedAt" | "limitWarnedAt">,
    hours: number,
    idle: boolean,
    now: Date
): LimitStep {
    // Asleep it takes no time from its limit, so nothing falls due.
    if (hours <= 0 || !machine.runFrom || machine.pausedAt) return "none";
    const left = machine.runFrom.getTime() + hours * HOUR_MS - now.getTime();
    // Never ended without having been told first.
    if (!machine.limitWarnedAt) return left <= WARN_BEFORE_MS ? "warn" : "none";
    const told = now.getTime() - machine.limitWarnedAt.getTime();
    if (left > 0 || told < WARN_BEFORE_MS) return "none";
    return idle || left <= -TURN_GRACE_MS ? "stop" : "none";
}

/** An environment's own limit, never past the administrator's. 0 is none. Pure. */
export function hoursFor(own: number | null | undefined, most: number): number {
    if (!own) return most;
    return most > 0 ? Math.min(own, most) : own;
}

/** Warn or end every machine whose time is up. Answers how many ended. */
export async function sweepMachineLimits(now = new Date()): Promise<number> {
    const db = machineDb();
    if (!db.agentMachine) return 0;
    const fallback = await mostHours();
    const limited = await db.agentEnvironmentMachine.findMany({ where: { mostHours: { not: null } } });
    const hoursOf = new Map(limited.map((row) => [row.environmentId, row.mostHours ?? 0]));
    const shortest = Math.min(...[fallback, ...hoursOf.values()].filter((hours) => hours > 0));
    if (!Number.isFinite(shortest)) return 0;
    // Nothing that came up later than this can be near any limit.
    const before = new Date(now.getTime() - shortest * HOUR_MS + WARN_BEFORE_MS);
    let ended = 0;
    let after: string | undefined;
    for (let page = 0; page < PAGES; page++) {
        const machines = await db.agentMachine.findMany({
            where: { runFrom: { lte: before }, pausedAt: null },
            orderBy: { sessionId: "asc" },
            take: PAGE,
            ...(after ? { cursor: { sessionId: after }, skip: 1 } : {})
        });
        if (machines.length === 0) break;
        after = machines.at(-1)!.sessionId;
        const sessions = await prisma.agentSession.findMany({
            where: {
                id: { in: machines.map((machine) => machine.sessionId) },
                place: "local",
                containerId: { not: null },
                state: { in: ["working", "waiting", "idle"] }
            },
            select: { id: true, state: true, environmentId: true }
        });
        for (const session of sessions) {
            const machine = machines.find((one) => one.sessionId === session.id)!;
            const hours = hoursFor(session.environmentId ? hoursOf.get(session.environmentId) : null, fallback);
            const step = limitStep(machine, hours, session.state !== "working", now);
            if (step === "none") continue;
            // Claimed on what was read, so two copies of this do it once.
            const claimed = await db.agentMachine.updateMany({
                where: { sessionId: session.id, runFrom: machine.runFrom, limitWarnedAt: machine.limitWarnedAt },
                data: step === "warn" ? { limitWarnedAt: now } : { runFrom: null }
            });
            if (claimed.count === 0) continue;
            if (step === "warn") {
                await noticeMachineEnding(session.id);
                continue;
            }
            try {
                await stopSession(session.id);
                await noticeMachineEnded(session.id, hours);
                ended += 1;
            } catch (error) {
                console.error(`[agent-machine] ${session.id}: not ended at its time limit:`, error);
                await db.agentMachine.updateMany({
                    where: { sessionId: session.id, runFrom: null },
                    data: { runFrom: machine.runFrom }
                });
            }
        }
        if (machines.length < PAGE) break;
    }
    return ended;
}
