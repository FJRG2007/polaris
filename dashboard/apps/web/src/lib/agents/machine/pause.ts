/**
 * Pausing a session's machine, which keeps its memory, and bringing it back.
 *
 * A machine nobody has used for a while pauses by itself, and everything that
 * uses one - a message, a terminal, a preview, a command - wakes it first
 * (`wakeMachine`). Never one with a turn running, a task left to finish, a
 * message waiting or a command in the background.
 *
 * Whether it is paused is kept beside the session, not as a session state: it
 * is still waiting for its person, only its machine is asleep.
 *
 * Server-only.
 */

import { isPassive, MachinePaused } from "./passive";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { readGoal } from "@/lib/polar/goals";
import { idlePauseMinutes } from "./settings";
import { BUSY_PROBE, readBusy } from "./busy";
import { finishActive } from "@/lib/polar/finish";
import { containerPorts } from "../session-ports";
import { machineDb, pausedSessionIds } from "./db";
import { inspectMachine, machineSupported, pauseEngine, unpauseEngine } from "./engine";

export interface MachineTarget {
    readonly hostId: string | null;
    readonly name: string;
}

/** The machine of a container session, or null where there is none to act on. */
export async function machineTarget(sessionId: string): Promise<MachineTarget | null> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { place: true, hostId: true, containerId: true }
    });
    if (!row || row.place !== "local" || !row.containerId) return null;
    return { hostId: row.hostId, name: row.containerId };
}

const waking = new Map<string, Promise<boolean>>();

/** Resume a paused machine. False, cheaply, when it is not paused. */
export function wakeMachine(sessionId: string): Promise<boolean> {
    // A timed read never shares a press's resume, nor a press a read's refusal.
    const running = isPassive() ? undefined : waking.get(sessionId);
    if (running) return running;
    if (isPassive()) return wake(sessionId);
    const work = wake(sessionId).finally(() => waking.delete(sessionId));
    waking.set(sessionId, work);
    return work;
}

async function wake(sessionId: string): Promise<boolean> {
    const table = machineDb().agentMachine;
    if (!table) return false;
    const row = await table.findUnique({ where: { sessionId } });
    if (!row?.pausedAt) return false;
    if (isPassive()) throw new MachinePaused();
    const target = await machineTarget(sessionId);
    if (target) {
        try {
            await unpauseEngine(target.hostId, target.name);
        } catch (error) {
            // Resumed by another copy of the dashboard, restarted or removed:
            // only one still paused is a failure.
            const seen = await inspectMachine(target.hostId, target.name);
            if (seen?.state === "paused") throw error;
        }
    }
    await clearPause(sessionId, row.pausedAt);
    return true;
}

/** Count the time it slept and note that it is in use again. Conditional on the
 *  same pause, so two writers count it once. */
export async function clearPause(sessionId: string, pausedAt: Date, now = new Date()): Promise<void> {
    const slept = Math.max(0, Math.round((now.getTime() - pausedAt.getTime()) / 1000));
    const row = await machineDb().agentMachine.findUnique({ where: { sessionId } });
    await machineDb().agentMachine.updateMany({
        where: { sessionId, pausedAt },
        data: {
            pausedAt: null,
            pausedBy: null,
            usedAt: now,
            pausedSeconds: { increment: slept },
            ...(row?.runFrom ? { runFrom: new Date(row.runFrom.getTime() + slept * 1000) } : {})
        }
    });
}

/** Note that somebody is using the machine, so it does not pause under them. */
export async function touchMachine(sessionId: string, now = new Date()): Promise<void> {
    const table = machineDb().agentMachine;
    if (!table) return;
    await table.upsert({
        where: { sessionId },
        create: { sessionId, usedAt: now },
        update: { usedAt: now }
    });
}

export type PauseRefusal = "running" | "finishing" | "queued" | "background" | "terminal" | "unsupported" | "gone";

/**
 * Pause one machine. Only one whose turn has finished: one waiting on an answer
 * is in the middle of its turn. A person may pause one with a terminal open;
 * the idle sweep does not.
 */
export async function pauseMachine(sessionId: string, by: "idle" | "person"): Promise<PauseRefusal | null> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { state: true, goal: true }
    });
    const target = await machineTarget(sessionId);
    if (!row || !target || core.isSessionOver(row.state as core.AgentSessionState)) return "gone";
    if (row.state !== "idle") return "running";
    if (finishActive(readGoal(row.goal)?.finish)) return "finishing";
    if ((await prisma.agentQueuedPrompt.count({ where: { sessionId } })) > 0) return "queued";
    if (!(await machineSupported(target.hostId))) return "unsupported";
    const seen = await inspectMachine(target.hostId, target.name);
    if (!seen || seen.state === "stopped") return "gone";
    if (seen.state === "running") {
        const ports = await containerPorts(target.hostId);
        let busy;
        try {
            const probe = await ports.runIn(target.name, ["sh", "-c", BUSY_PROBE]);
            busy = readBusy(probe.output);
        } finally {
            await Promise.resolve(ports.dispose?.()).catch(() => undefined);
        }
        if (busy === "background") return "background";
        if (busy === "terminal" && by === "idle") return "terminal";
    }
    // Marked before it is frozen: whatever arrives in between finds the mark and
    // resumes it, where the other order would send a command to a frozen machine.
    const now = new Date();
    await machineDb().agentMachine.upsert({
        where: { sessionId },
        create: { sessionId, pausedAt: now, pausedBy: by },
        update: { pausedAt: now, pausedBy: by }
    });
    try {
        if (seen.state === "running") await pauseEngine(target.hostId, target.name);
    } catch (error) {
        await machineDb().agentMachine.updateMany({
            where: { sessionId, pausedAt: now },
            data: { pausedAt: null, pausedBy: null }
        });
        throw error;
    }
    // Loaded here: the notice reaches every channel, which this file has no other use for.
    void import("./notices")
        .then((machine) => machine.noticeMachine(sessionId, "paused"))
        .catch(() => undefined);
    return null;
}

/** Whether a session has sat unused for `minutes`. Pure; 0 is never. */
export function idleFor(
    marks: readonly (Date | null | undefined)[],
    minutes: number,
    now: Date
): boolean {
    if (minutes <= 0) return false;
    const last = Math.max(0, ...marks.map((mark) => mark?.getTime() ?? 0));
    return last > 0 && now.getTime() - last >= minutes * 60_000;
}

/** The least an environment can set, and so the youngest worth looking at. */
const YOUNGEST_MS = 5 * 60_000;
const SWEEP_PAGE = 100;
const SWEEP_PAGES = 5;

/** Pause every machine idle for its environment's time, else the
 *  administrator's. Answers how many paused. */
export async function sweepIdleMachines(now = new Date()): Promise<number> {
    const db = machineDb();
    if (!db.agentMachine) return 0;
    const fallback = await idlePauseMinutes();
    let paused = 0;
    let after: string | undefined;
    for (let page = 0; page < SWEEP_PAGES; page++) {
        const rows = await prisma.agentSession.findMany({
            where: {
                state: "idle",
                place: "local",
                containerId: { not: null },
                lastEventAt: { lt: new Date(now.getTime() - YOUNGEST_MS) }
            },
            select: { id: true, lastEventAt: true, startedAt: true, environmentId: true },
            orderBy: { id: "asc" },
            take: SWEEP_PAGE,
            ...(after ? { cursor: { id: after }, skip: 1 } : {})
        });
        if (rows.length === 0) break;
        after = rows.at(-1)!.id;
        const ids = rows.map((row) => row.id);
        const environmentIds = [...new Set(rows.flatMap((row) => (row.environmentId ? [row.environmentId] : [])))];
        const [asleep, machines, environments] = await Promise.all([
            pausedSessionIds(ids),
            db.agentMachine.findMany({ where: { sessionId: { in: ids } }, select: { sessionId: true, usedAt: true } }),
            db.agentEnvironmentMachine.findMany({ where: { environmentId: { in: environmentIds } } })
        ]);
        for (const row of rows) {
            if (asleep.has(row.id)) continue;
            const environment = environments.find((one) => one.environmentId === row.environmentId);
            const minutes = environment?.idlePauseMinutes ?? fallback;
            const used = machines.find((one) => one.sessionId === row.id)?.usedAt;
            if (!idleFor([row.lastEventAt, row.startedAt, used], minutes, now)) continue;
            const refused = await pauseMachine(row.id, "idle").catch((error: unknown) => {
                console.error(`[agent-machine] ${row.id}: not paused:`, error);
                return "gone" as const;
            });
            if (!refused) paused += 1;
        }
        if (rows.length < SWEEP_PAGE) break;
    }
    return paused;
}
