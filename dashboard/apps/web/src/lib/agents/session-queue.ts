/**
 * Sessions that wait for a free slot instead of being refused.
 *
 * Over either ceiling in `session-capacity`, a session is created `queued`: the
 * row, its branch and its first prompt exist, but no machine does. A sweep
 * starts queued sessions as slots free - first in, first out within one account,
 * and taking turns between accounts, so one person who queued twenty does not
 * hold everybody else behind them.
 *
 * Everything lives in the database, so a restart loses nothing: the next sweep
 * finds the same queue. A sweep claims each session with a conditional update
 * (`queued` -> `starting`) under an advisory lock, so two sweeps at once - the
 * timer and a Stop that just freed a slot - never start the same session twice
 * or overfill a ceiling between them.
 */

import { noteStartedFrom, startingFromId } from "./machine/saved-image";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as runtime from "@/lib/agents/session-runtime";
import * as sessions from "@/lib/agents/session-service";
import * as environmentsStore from "@/lib/agents/environments/store";
import * as capacity from "@/lib/agents/session-capacity";
import { takeSpare } from "@/lib/agents/session-spares";
import { sessionLimitRefusal } from "@/lib/agents/agent-usage-limits";

/** One queued session, as the planner needs it. */
export interface QueuedEntry {
    readonly id: string;
    readonly accountId: string;
    readonly queuedAt: Date;
}

/**
 * Which queued sessions to start now, in order.
 *
 * Pure, so the fairness can be asserted without a database. Accounts take turns:
 * each round gives one slot to every account that still has room and something
 * waiting, accounts ordered by how long their oldest entry has waited. Inside an
 * account the order is strictly the order things were queued.
 */
export function planQueue(
    queue: readonly QueuedEntry[],
    aliveByAccount: ReadonlyMap<string, number>,
    perAccount: number,
    freeTotal: number
): string[] {
    const byAccount = new Map<string, QueuedEntry[]>();
    for (const entry of [...queue].sort((a, b) => a.queuedAt.getTime() - b.queuedAt.getTime())) {
        const list = byAccount.get(entry.accountId) ?? [];
        list.push(entry);
        byAccount.set(entry.accountId, list);
    }
    const alive = new Map(aliveByAccount);
    const picked: string[] = [];
    let free = Math.max(0, freeTotal);
    while (free > 0) {
        const round = [...byAccount.entries()]
            .filter(([account, list]) => list.length > 0 && (alive.get(account) ?? 0) < perAccount)
            .sort(([, a], [, b]) => a[0]!.queuedAt.getTime() - b[0]!.queuedAt.getTime());
        if (round.length === 0) break;
        for (const [account, list] of round) {
            if (free === 0) break;
            const next = list.shift();
            if (!next) continue;
            picked.push(next.id);
            alive.set(account, (alive.get(account) ?? 0) + 1);
            free -= 1;
        }
    }
    return picked;
}

/**
 * When a queued session joined the queue: its creation, or for one reopened
 * after it ended the moment it was asked to start again (`startedAt`, set by
 * `reopenSessionRecord`). Ordering by creation alone put a reopened session
 * ahead of every start that had been waiting for it.
 */
export function queueKey(row: { startedAt: Date | null; createdAt: Date }): Date {
    return row.startedAt ?? row.createdAt;
}

/** Where a queued session stands: 1 is next. Counted within its own account,
 *  which is the order this person can actually reason about. */
export async function queuePosition(sessionId: string): Promise<number | null> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { state: true, startedById: true, startedAt: true, createdAt: true }
    });
    if (!row || row.state !== "queued") return null;
    const key = queueKey(row);
    const ahead = await prisma.agentSession.count({
        where: {
            state: "queued",
            startedById: row.startedById,
            OR: [{ startedAt: { lt: key } }, { startedAt: null, createdAt: { lt: key } }]
        }
    });
    return ahead + 1;
}

/**
 * Where each of these queued sessions stands, in one read: 1 is next, counted
 * within the account that queued it, as `queuePosition` does for one. Sessions
 * that are not queued are left out.
 */
export async function queuePositions(
    sessions: readonly { id: string; state: string }[]
): Promise<Record<string, number>> {
    const queued = sessions.filter((session) => session.state === "queued").map((s) => s.id);
    if (queued.length === 0) return {};
    const own = await prisma.agentSession.findMany({
        where: { id: { in: queued } },
        select: { startedById: true }
    });
    const accounts = [
        ...new Set(own.map((row) => row.startedById).filter((id): id is string => id !== null))
    ];
    const rows = await prisma.agentSession.findMany({
        where: { state: "queued", startedById: { in: accounts } },
        select: { id: true, startedById: true, startedAt: true, createdAt: true },
        orderBy: { createdAt: "asc" },
        take: accounts.length * MAX_QUEUED_PER_ACCOUNT
    });
    return rankWithinAccount(
        [...rows].sort((a, b) => queueKey(a).getTime() - queueKey(b).getTime())
    );
}

/** 1-based rank of each row within its own account, in the order given. */
export function rankWithinAccount(
    rows: readonly { id: string; startedById: string | null }[]
): Record<string, number> {
    const seen = new Map<string | null, number>();
    const out: Record<string, number> = {};
    for (const row of rows) {
        const next = (seen.get(row.startedById) ?? 0) + 1;
        seen.set(row.startedById, next);
        out[row.id] = next;
    }
    return out;
}

/** How many sessions wait at most, per account. A queue is a promise to start
 *  something later, and an unbounded one is a promise nobody can keep. */
export const MAX_QUEUED_PER_ACCOUNT = 20;

/** The prompt a queued session was given, kept as its first message. */
async function firstPrompt(sessionId: string): Promise<string | null> {
    // The newest one typed here: a reopened session's earlier prompts were
    // answered before it stopped, and a row copied from another session (its
    // vendor id says so) or synced from the transcript was never this start's.
    const message = await prisma.agentSessionMessage.findFirst({
        where: { sessionId, role: "user", kind: "text", vendorId: null },
        orderBy: { createdAt: "desc" },
        select: { body: true }
    });
    return message?.body ?? null;
}

/**
 * How long a session must have sat idle before it may be stopped to make room.
 * A session that just finished a turn, or one that has only just come up and
 * not reported yet, is left alone; one idle for longer is somebody's earlier
 * conversation, still readable and carried on with Continue.
 */
export const IDLE_RETIRE_AFTER_MS = 60_000;

/**
 * How many of an account's sessions to stop so that `wanted` more can start:
 * as many as it is over its ceiling, never more than the idle ones it has.
 */
export function idleToRetire(
    mine: number,
    perAccount: number,
    wanted: number,
    idle: number
): number {
    const needed = mine + Math.min(wanted, perAccount) - perAccount;
    return Math.max(0, Math.min(needed, idle));
}

/**
 * Free this account's slots by stopping its own sessions that sit idle, oldest
 * first, so that `wanted` new ones can start.
 *
 * Idle is a session whose agent finished its turn and is waiting for the next
 * message - nothing is running and nothing is asked. Those held their slot
 * forever: the per-account ceiling counted them, nothing ever ended them, and
 * the queue only moves when a session ends, so the fourth session somebody
 * opened waited behind three conversations from yesterday and never started.
 * Stopping one saves its work to its branch first (`stopSession`) and keeps its
 * conversation, which is what an older chat is to anybody used to one.
 *
 * Only the account's own sessions, and only idle ones: a session that is
 * working or waiting on an answer is somebody's live work, and the
 * deployment-wide ceiling is never relieved at another person's expense.
 * Returns how many were stopped.
 */
export async function makeRoom(
    userId: string | null,
    wanted = 1,
    now = Date.now()
): Promise<number> {
    if (!userId || wanted <= 0) return 0;
    const current = await capacity.sessionCapacity(userId);
    const target = idleToRetire(current.mine, current.perAccount, wanted, current.perAccount);
    if (target === 0) return 0;
    const where = retirable(userId, new Date(now - IDLE_RETIRE_AFTER_MS));
    const idle = await prisma.agentSession.findMany({
        where,
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        select: { id: true },
        take: current.perAccount
    });
    let stopped = 0;
    for (const row of idle) {
        if (stopped >= target) break;
        // Claimed with a conditional write, so two admissions at once never
        // stop the same session twice, and a session that started a turn or got
        // a message since the read above is no longer idle and is left alone.
        const won = await prisma.agentSession.updateMany({
            where: { ...where, id: row.id },
            data: {
                state: "stopped",
                finishedAt: new Date(now),
                retiredAt: new Date(now),
                tokenHash: null
            }
        });
        if (won.count !== 1) continue;
        stopped += 1;
        // The slot is already free; this saves the work and takes the machine
        // down. A failure there is the same one Stop swallows, so it is logged.
        await runtime.stopSession(row.id).catch((error: unknown) => {
            console.error(`[agent-queue] could not take down idle session ${row.id}:`, error);
        });
    }
    return stopped;
}

/** An account's sessions that may give their slot up: idle since before
 *  `cutoff`, with nothing said to them since. A message somebody just sent is
 *  recorded before it reaches the machine, while the session still reads idle
 *  until the agent reports the turn, so the message is what marks it busy. */
function retirable(userId: string, cutoff: Date) {
    return {
        startedById: userId,
        state: "idle",
        // Not one waiting for a usage limit to reset: its turn is sent again then.
        limitWaitUntil: null,
        updatedAt: { lt: cutoff },
        messages: { none: { role: "user", createdAt: { gte: cutoff } } }
    } as const;
}

/** Make room, for every account with sessions waiting, among its own idle
 *  sessions. Bounded by the queue read the sweep makes anyway. */
async function makeRoomForQueue(): Promise<void> {
    const waiting = await prisma.agentSession.groupBy({
        by: ["startedById"],
        where: { state: "queued" },
        _count: { _all: true },
        // Prisma refuses a bounded groupBy without an order.
        orderBy: { startedById: "asc" },
        take: 100
    });
    for (const group of waiting) {
        await makeRoom(group.startedById, group._count._all).catch((error: unknown) => {
            console.error(`[agent-queue] could not make room for ${group.startedById}:`, error);
        });
    }
}

/** Claim what fits, under one lock, and return the ids that are now ours. */
async function claim(): Promise<string[]> {
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
            "SELECT pg_advisory_xact_lock(hashtext('polaris.agents.session-queue'))"
        );
        const queue = await tx.agentSession.findMany({
            where: { state: "queued" },
            orderBy: { createdAt: "asc" },
            select: { id: true, startedById: true, startedAt: true, createdAt: true },
            take: 500
        });
        if (queue.length === 0) return [];
        const [perAccount, totalCeiling] = await Promise.all([
            capacity.perAccountCeiling(),
            capacity.totalCeiling()
        ]);
        const alive = await tx.agentSession.groupBy({
            by: ["startedById"],
            where: { state: { in: [...capacity.ALIVE_STATES] } },
            _count: { _all: true }
        });
        const aliveByAccount = new Map(
            alive.map((row) => [row.startedById ?? "", row._count._all] as const)
        );
        const total = alive.reduce((sum, row) => sum + row._count._all, 0);
        const planned = planQueue(
            queue.map((row) => ({
                id: row.id,
                accountId: row.startedById ?? "",
                queuedAt: queueKey(row)
            })),
            aliveByAccount,
            perAccount,
            totalCeiling - total
        );
        const claimed: string[] = [];
        for (const id of planned) {
            const moved = await tx.agentSession.updateMany({
                where: { id, state: "queued" },
                data: { state: "starting" }
            });
            if (moved.count === 1) claimed.push(id);
        }
        return claimed;
    });
}

/**
 * Start what the ceilings now allow. Safe to call from anywhere and as often as
 * wanted: what one call claimed the next one does not see as queued.
 */
export async function sweepSessionQueue(): Promise<number> {
    await makeRoomForQueue().catch(() => undefined);
    const claimed = await claim();
    for (const id of claimed) {
        const reissued = await sessions.reissueSessionToken(id);
        if (!reissued) continue;
        try {
            await runtime.startSession(reissued.session, reissued.token);
        } catch {
            // startSession has already recorded the failure on the session.
            continue;
        }
        const prompt = await firstPrompt(id);
        if (prompt) void runtime.deliverFirstPrompt(id, prompt).catch(() => undefined);
    }
    return claimed.length;
}

/** What admitting a session came to. */
export interface Admission {
    readonly session: sessions.SessionView;
    /** Null when it started, otherwise where it stands in its account's queue. */
    readonly queuedAt: number | null;
    /** What stopped it starting, already recorded on the session. */
    readonly startError?: unknown;
}

/**
 * The workspace shelf a new session lands on: the one its caller named, or else
 * the shelf of the session it was forked from or asked for by, so a fork or a
 * sub-agent never drops out of the organization its parent works in. Personal
 * when there is neither.
 */
async function shelfOf(input: sessions.SessionCreateInput): Promise<string | null> {
    if (input.orgId !== undefined) return input.orgId;
    const from = input.parentId ?? input.spawnedById ?? null;
    if (!from) return null;
    const parent = await prisma.agentSession.findUnique({
        where: { id: from },
        select: { orgId: true }
    });
    return parent?.orgId ?? null;
}

/**
 * Create a session and start it, or queue it when a ceiling is full.
 *
 * The one way a session comes into being, from the screen, from MCP and from an
 * orchestration run alike, so no path can skip the ceiling again. The prompt is
 * recorded as the session's first message either way. A session that started
 * is handed it by the caller (`runtime.deliverFirstPrompt`); a queued one gets it
 * from the sweep once it has a terminal to type into.
 */
export async function admitSession(
    requested: sessions.SessionCreateInput,
    prompt: string | null
): Promise<Admission> {
    // A start that named no environment runs in its person's default, or its
    // parent's (`defaultEnvironmentFor`): every path - a schedule, an
    // orchestration run, a fork - gets the same one the Code screen would.
    const orgId = await shelfOf(requested);
    const input = {
        ...requested,
        orgId,
        environmentId: await environmentsStore.defaultEnvironmentFor({ ...requested, orgId })
    };
    const spent = await sessionLimitRefusal(input.startedById, input.repoId ?? null);
    if (spent) throw new sessions.SessionRefusal(spent);
    // The person's own conversations that sit idle give their slot up first,
    // so a new session starts now instead of queueing behind them.
    await makeRoom(input.startedById).catch((error: unknown) => {
        console.error(`[agent-queue] could not make room for ${input.startedById}:`, error);
    });
    const full = capacity.capacityRefusal(await capacity.sessionCapacity(input.startedById));
    if (full) {
        const waiting = await prisma.agentSession.count({
            where: { state: "queued", startedById: input.startedById }
        });
        if (waiting >= MAX_QUEUED_PER_ACCOUNT) {
            throw new sessions.SessionRefusal(
                `You already have ${waiting} sessions waiting to start, which is as many as one account may queue. Cancel one, or wait for one to start.`
            );
        }
        const { session } = await sessions.createSession({ ...input, queued: true });
        const from = startingFromId();
        if (from) await noteStartedFrom(session.id, from);
        if (prompt) await sessions.addSessionMessage(session.id, "user", prompt, input.startedById);
        return { session, queuedAt: (await queuePosition(session.id)) ?? 1 };
    }
    // The spare this person's Code started while they typed, when the session
    // can be it: created under its id and on its server. See `session-spares`.
    // A spare booted before anybody picked an agent, so its tool carries no
    // agent's rules: a session with rules boots fresh.
    // Nor a session in an environment: its variables, script and network are
    // the boot's, and a spare booted before anybody picked one.
    const spare =
        input.agentPermission?.length || input.environmentId || startingFromId()
            ? null
            : await takeSpare(input.startedById, input);
    const { session, token } = await sessions.createSession(
        spare ? { ...input, id: spare.id, hostId: spare.hostId } : input
    );
    // Before it starts: the start reads which machine to build from.
    const from = startingFromId();
    if (from) await noteStartedFrom(session.id, from);
    try {
        await runtime.startSession(session, token);
    } catch (startError) {
        return { session, queuedAt: null, startError };
    }
    // Recorded here; delivered by the caller, inside `after()` where there is a
    // request, because the terminal is a clone and an install away.
    if (prompt) await sessions.addSessionMessage(session.id, "user", prompt, input.startedById);
    return { session, queuedAt: null };
}

/**
 * Start a session that ended again, as itself: the same record, thread, branch
 * and conversation, on a new machine. The agent reopens its conversation from
 * the id it reported (`vendorSessionId`): `--resume <id>` in the terminal,
 * ACP `session/load` and Codex `thread/resume` in Chat. A prompt is recorded
 * as the next message and delivered once the agent is up. Over a ceiling it
 * waits in the queue like any start. Null when it had not ended (another tab
 * reopened it first), so a double send never starts two machines.
 */
export async function reopenSession(
    sessionId: string,
    userId: string,
    prompt: string | null
): Promise<Admission | null> {
    await makeRoom(userId).catch((error: unknown) => {
        console.error(`[agent-queue] could not make room for ${userId}:`, error);
    });
    if (!(await sessions.reopenSessionRecord(sessionId))) return null;
    if (prompt) await sessions.addSessionMessage(sessionId, "user", prompt, userId);
    const full = capacity.capacityRefusal(await capacity.sessionCapacity(userId));
    if (full) {
        const view = await sessions.sessionViewById(sessionId);
        return view ? { session: view, queuedAt: (await queuePosition(sessionId)) ?? 1 } : null;
    }
    // Claimed the way the sweep claims, so the sweep never starts it a second time.
    const claimed = await prisma.agentSession.updateMany({
        where: { id: sessionId, state: "queued" },
        data: { state: "starting" }
    });
    const reissued = claimed.count > 0 ? await sessions.reissueSessionToken(sessionId) : null;
    if (!reissued) return null;
    try {
        await runtime.startSession(reissued.session, reissued.token);
    } catch (startError) {
        return { session: reissued.session, queuedAt: null, startError };
    }
    return { session: reissued.session, queuedAt: null };
}

/** Take a queued session out of the queue. False when it was no longer queued
 *  (it started in the meantime), so the caller stops it the ordinary way. */
export async function cancelQueued(sessionId: string): Promise<boolean> {
    const moved = await prisma.agentSession.updateMany({
        where: { id: sessionId, state: "queued" },
        data: {
            state: "stopped",
            tokenHash: null,
            finishedAt: new Date(),
            detail: "Canceled before it started."
        }
    });
    return moved.count === 1;
}

/** The most live sessions one person's ban ends in one go. */
const MAX_ENDED_ON_BAN = 500;

/**
 * End every live session a person started or that works in one of their
 * repositories - what banning them does.
 *
 * Their tokens stop working first, in one statement, so the ban holds before
 * any machine is touched: a running session's token otherwise went on acting
 * on `/api/mcp`. Each one is then ended the ordinary way - a
 * queued one taken out of the queue, a running one stopped with its work
 * saved - without holding up the person who pressed Ban. Answers how many.
 */
export async function endSessionsOf(userId: string): Promise<number> {
    const rows = await prisma.agentSession.findMany({
        where: {
            state: { notIn: ["stopped", "failed"] },
            OR: [{ startedById: userId }, { repo: { ownerId: userId } }]
        },
        select: { id: true },
        take: MAX_ENDED_ON_BAN
    });
    if (rows.length === 0) return 0;
    const ids = rows.map((row) => row.id);
    await prisma.agentSession.updateMany({ where: { id: { in: ids } }, data: { tokenHash: null } });
    void (async () => {
        for (const id of ids) {
            try {
                if (!(await cancelQueued(id))) await runtime.stopSession(id);
            } catch (error) {
                console.error(`[agent-session] ${id}: could not end it on its owner's ban`, error);
            }
        }
    })();
    return ids.length;
}

/** Whether a state is one the queue owns, re-exported for screens. */
export const isQueued = core.isSessionQueued;
