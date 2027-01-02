/**
 * A Code session left to finish on its own (`lib/polar/finish.ts`): what
 * follows each of its turns, and what follows each change GitHub reports on its
 * pull request.
 *
 * When its goal ends the branch is pushed and the pull request opened with the
 * account of whoever started it; a "merge it" task is merged once its checks
 * pass and nobody objects, pinned to the commit that passed. Feedback turns
 * (`session-feedback.ts`) push again. Work that stops short still leaves its
 * pull request, is never merged, and the person is told why.
 *
 * Every step reads its state from the row and writes over exactly the state it
 * read, so a turn's end, a webhook and the poll can arrive together, and a
 * restart loses nothing: the next poll carries on.
 *
 * Server-only.
 */

import * as github from "@/lib/github-service";
import { appBaseUrl } from "@/lib/domain-service";
import * as finishes from "@/lib/polar/finish";
import { prisma, type Prisma } from "@polaris/db";
import { noticeSessionFinish, noticeSessionPull, polarSessionHref } from "@/lib/agents/agent-notices";
import * as review from "@/lib/agents/session-review";
import { checksTally } from "@/lib/agents/session-review-loop";
import { sessionViewById } from "@/lib/agents/session-service";
import { continuationText, continuesAfter, readGoal, type PolarGoal } from "@/lib/polar/goals";
import { classifyActionRisk } from "@/lib/agents/action-risk";
import { agentRunsUnattended, type AgentSessionPlace } from "@polaris/core";
import {
    judgeSessionGoal,
    sendGoalTurn,
    sessionGoal,
    setSessionGoal
} from "@/lib/agents/session-goal";

/** The states in which the agent may still add to the branch. */
const BUSY = new Set(["queued", "starting", "working", "waiting"]);

interface FinishRow {
    goal: PolarGoal;
    finish: finishes.PolarFinish;
    state: string;
    ownerId: string;
}

async function finishRow(sessionId: string): Promise<FinishRow | null> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { goal: true, state: true, startedById: true }
    });
    const goal = readGoal(row?.goal);
    if (!row?.startedById || !goal?.finish) return null;
    return { goal, finish: goal.finish, state: row.state, ownerId: row.startedById };
}

/** Writes the finish only over the one it was read from; false when it moved. */
async function saveFinish(
    sessionId: string,
    from: FinishRow,
    change: Partial<finishes.PolarFinish>
): Promise<boolean> {
    const finish = { ...from.finish, ...change };
    const { count } = await prisma.agentSession.updateMany({
        where: {
            id: sessionId,
            AND: [
                { goal: { path: ["id"], equals: from.goal.id } },
                { goal: { path: ["turns"], equals: from.goal.turns } },
                { goal: { path: ["finish", "mode"], equals: from.finish.mode } },
                { goal: { path: ["finish", "status"], equals: from.finish.status } },
                { goal: { path: ["finish", "at"], equals: from.finish.at } }
            ]
        },
        data: { goal: { ...from.goal, finish } as unknown as Prisma.InputJsonValue }
    });
    return count > 0;
}

/** Leave a session to finish on its own from its creation. */
export async function startFinish(
    sessionId: string,
    mode: finishes.FinishMode,
    task: string,
    condition: string | null = null
): Promise<void> {
    await setSessionGoal(sessionId, condition ?? finishes.finishCondition(task), Date.now(), mode);
}

/**
 * Change what a running session does with its work, or hand it back (`null`).
 * One already under way keeps its goal and only changes its end; one with no
 * goal, or whose goal is over, gets one from what it was last asked.
 */
export async function changeFinish(
    sessionId: string,
    mode: finishes.FinishMode | null
): Promise<void> {
    const goal = await sessionGoal(sessionId);
    if (goal && (goal.status === "active" || finishes.finishActive(goal.finish))) {
        const now = Date.now();
        const next: PolarGoal = {
            ...goal,
            // From an hour to a night, and never back: the time already
            // promised stands.
            ...(mode
                ? {
                      maxTurns: Math.max(goal.maxTurns, finishes.FINISH_TURNS_MAX),
                      deadline: Math.max(goal.deadline, now + finishes.FINISH_MINUTES_MAX * 60_000)
                  }
                : {}),
            finish: mode ? { ...(goal.finish ?? finishes.newFinish(mode, now)), mode } : null
        };
        await prisma.agentSession.updateMany({
            where: { id: sessionId, goal: { path: ["id"], equals: goal.id } },
            data: { goal: next as unknown as Prisma.InputJsonValue }
        });
        return;
    }
    if (!mode) return;
    const asked = await prisma.agentSessionMessage.findFirst({
        where: { sessionId, role: "user", kind: "text" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { body: true }
    });
    await setSessionGoal(sessionId, finishes.finishCondition(asked?.body ?? ""), Date.now(), mode);
}

/** Carry a session on from where it stands, once it was left to finish. */
export async function nudgeFinish(sessionId: string): Promise<void> {
    const row = await finishRow(sessionId);
    if (row && row.state === "idle") await settleTurn(sessionId);
}

/**
 * Whether nobody is there to answer this session: it was left to finish on its
 * own, a schedule started it and its first turn is not over, or it belongs to a
 * run whose work is to be finished without its person.
 */
async function nobodyThere(sessionId: string, goal: unknown): Promise<boolean> {
    if (finishes.finishActive(readGoal(goal)?.finish)) return true;
    const [scheduled, run] = await Promise.all([
        prisma.agentSessionScheduleRun.count({
            where: { sessionId, finishedAt: null, schedule: { targetSessionId: null } }
        }),
        prisma.agentOrchestrationRun.count({
            where: {
                status: "active",
                finish: { not: null },
                OR: [
                    { coordinatorSessionId: sessionId },
                    { tasks: { some: { sessionId, status: "dispatched" } } }
                ]
            }
        })
    ]);
    return scheduled > 0 || run > 0;
}

/**
 * What nobody being there answers for a question or a plan, or null when the
 * person is there to be asked.
 */
export async function unattendedAnswer(
    sessionId: string,
    kind: "questions" | "plan"
): Promise<{ status: "allow" | "deny"; answer: { feedback?: string } } | null> {
    const row = await prisma.agentSession
        .findUnique({ where: { id: sessionId }, select: { goal: true } })
        .catch(() => null);
    if (!row || !(await nobodyThere(sessionId, row.goal).catch(() => false))) return null;
    return kind === "plan"
        ? { status: "allow", answer: {} }
        : { status: "deny", answer: { feedback: finishes.NOBODY_THERE } };
}

/**
 * What nobody being there answers for a permission, or null when the person is
 * there to be asked. Everything is allowed where the session has full access;
 * elsewhere what `auto` would let through is, and the rest is refused with
 * words the agent can act on. Never left waiting: that ends the night's work.
 */
export async function unattendedPermission(
    sessionId: string,
    tool: string,
    input: unknown
): Promise<{ status: "allow" | "deny"; answer: { feedback?: string } } | null> {
    const session = await prisma.agentSession
        .findUnique({
            where: { id: sessionId },
            select: {
                goal: true,
                place: true,
                workdir: true,
                unattended: true,
                permissionMode: true
            }
        })
        .catch(() => null);
    if (!session || !(await nobodyThere(sessionId, session.goal).catch(() => false))) return null;
    const full = session.permissionMode
        ? session.permissionMode === "full"
        : agentRunsUnattended(session.place as AgentSessionPlace, session.unattended);
    const allowed =
        full || classifyActionRisk(tool, input, { cwd: session.workdir || null }).risk === "safe";
    return allowed
        ? { status: "allow", answer: {} }
        : { status: "deny", answer: { feedback: finishes.NOT_ALLOWED_ALONE } };
}

/**
 * After a turn ends with nothing queued behind it: judge the goal, and once
 * there is nothing left to continue, ship the work. Never throws.
 */
export async function settleTurn(sessionId: string): Promise<void> {
    const judged = await judgeSessionGoal(sessionId);
    try {
        const row = await finishRow(sessionId);
        if (!row || !finishes.finishActive(row.finish)) return;
        if (row.goal.status === "active") {
            // Not judged (it waits on a person, or was stopped), or going on.
            if (!judged || continuesAfter(judged)) return;
        } else if (BUSY.has(row.state) && !judged) return;
        await ship(sessionId, row);
    } catch (error) {
        console.error(
            `[agent-session] ${sessionId}: the finished work could not be shipped`,
            error
        );
    }
}

/** How long a turn's own end is given before the sweep looks at it. */
const SETTLE_MS = 5 * 60_000;
/** How long shipping finished work is tried again before its person is told. */
const SHIP_RETRY_MS = 60 * 60_000;
/** A goal still being worked toward is picked up again only this recently:
 *  past it, it waits on its person. */
const RESUME_WITHIN_MS = (finishes.FINISH_MINUTES_MAX + 120) * 60_000;
const SWEEP_TAKE = 20;

/**
 * Work whose shipping failed, or whose turn ended as Polaris restarted: nothing
 * else looks at an idle session again. Tried again until it has failed for an
 * hour, and then its person is told.
 */
export async function sweepFinishes(now = Date.now()): Promise<void> {
    const stuck = await prisma.agentSession.findMany({
        where: {
            state: "idle",
            lastEventAt: { lt: new Date(now - SETTLE_MS) },
            // Resting until a limit resets or a time comes: those wake it.
            limitWaitUntil: null,
            goalWakeAt: null,
            goal: { path: ["finish", "status"], equals: "working" },
            OR: [
                { NOT: { goal: { path: ["status"], equals: "active" } } },
                { lastEventAt: { gt: new Date(now - RESUME_WITHIN_MS) } }
            ]
        },
        orderBy: { lastEventAt: "desc" },
        select: { id: true, turnFailedAt: true },
        take: SWEEP_TAKE
    });
    for (const { id, turnFailedAt } of stuck) {
        if (await deliverAgain(id, now)) continue;
        if (turnFailedAt && (await retryTurn(id, turnFailedAt.getTime(), now))) continue;
        await settleTurn(id);
        try {
            const row = await finishRow(id);
            if (
                row?.finish.status !== "working" ||
                row.goal.status === "active" ||
                row.state !== "idle"
            )
                continue;
            if (now - (row.goal.endedAt ?? row.finish.at) < SHIP_RETRY_MS) continue;
            const reason = row.finish.mode === "branch" ? "push" : "github";
            if (await saveFinish(id, row, { status: "stopped", reason, at: now }))
                await noticeSessionFinish(id, "stopped", { reason, number: row.finish.number });
        } catch (error) {
            console.error(`[agent-session] ${id}: unfinished work could not be swept`, error);
        }
    }
}

async function needsSignIn(sessionId: string): Promise<boolean> {
    const last = await prisma.agentSessionEvent.findFirst({
        where: { sessionId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { kind: true }
    });
    return last?.kind === "signin.needed";
}

/** Whether this person may still run sessions: asked again at each retry. */
async function mayRun(ownerId: string): Promise<boolean> {
    const { ownerMayRun } = await import("@/lib/agents/schedule-events");
    return (await ownerMayRun(ownerId)) !== null;
}

/**
 * The turn again after it failed at `failedAt`. True when the session is this
 * function's to handle, tried now or still waiting its turn; false when its
 * goal is over and there is only the work to ship. Never throws.
 */
async function retryTurn(sessionId: string, failedAt: number, now: number): Promise<boolean> {
    try {
        const row = await finishRow(sessionId);
        if (!row || row.goal.status !== "active") return false;
        if (row.goal.pausedAt || row.goal.waiting || now >= row.goal.deadline) return true;
        const retry = finishes.retryDue(row.finish, failedAt, now);
        if (!retry || !(await mayRun(row.ownerId))) return true;
        // Claimed first, so two sweeps never send it twice.
        if (await saveFinish(sessionId, row, { retry, at: now }))
            await sendGoalTurn(sessionId, row.ownerId, row.goal);
    } catch (error) {
        console.error(`[agent-session] ${sessionId}: the failed turn was not tried again`, error);
    }
    return true;
}

/**
 * The task itself again when it never reached the agent: nothing was asked, so
 * there is no turn to judge. True while this is what the session waits for.
 */
async function deliverAgain(sessionId: string, now: number): Promise<boolean> {
    try {
        const row = await finishRow(sessionId);
        if (row?.goal.status !== "active" || row.goal.pausedAt) return false;
        const heard = await prisma.agentSessionEvent.count({
            where: { sessionId, kind: { in: ["prompt", "turn.end", "tool.start"] } }
        });
        if (heard > 0) return false;
        const first = await prisma.agentSessionMessage.findFirst({
            where: { sessionId, role: "user", kind: "text" },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { body: true }
        });
        if (!first?.body) return false;
        const retry = finishes.retryDue(row.finish, row.finish.at, now);
        if (!retry || !(await mayRun(row.ownerId))) return true;
        if (await saveFinish(sessionId, row, { retry, at: now })) {
            const { deliverFirstPrompt } = await import("@/lib/agents/session-runtime");
            // It waits for the agent to come up, and says on the session if it cannot.
            void deliverFirstPrompt(sessionId, first.body);
        }
        return true;
    } catch (error) {
        console.error(`[agent-session] ${sessionId}: its task was not sent again`, error);
        return false;
    }
}

/**
 * Work left on its own whose turn hung, or whose machine ended under it: a hung
 * turn is stopped and asked again, an ended machine is started again on the
 * same conversation. One a person stopped is never brought back.
 */
export async function sweepStalled(now = Date.now()): Promise<void> {
    const quiet = { lt: new Date(now - finishes.STALL_MS) };
    const rows = await prisma.agentSession.findMany({
        where: {
            limitWaitUntil: null,
            AND: [
                { goal: { path: ["status"], equals: "active" } },
                { goal: { path: ["finish", "status"], equals: "working" } }
            ],
            OR: [
                { state: { in: ["working", "waiting"] }, lastEventAt: quiet },
                {
                    state: "failed",
                    finishedAt: { gt: new Date(now - RESUME_WITHIN_MS) }
                }
            ]
        },
        orderBy: { lastEventAt: "asc" },
        select: {
            id: true,
            state: true,
            lastEventAt: true,
            finishedAt: true,
            place: true,
            runnerId: true
        },
        take: SWEEP_TAKE
    });
    for (const session of rows) {
        try {
            const row = await finishRow(session.id);
            if (!row || row.state !== session.state || row.goal.pausedAt) continue;
            // A computer that is off is waited for, without using up a try.
            if (session.place === "computer" && session.runnerId) {
                const { computerFor } = await import("@/lib/computers/computer-service");
                if (!(await computerFor(row.ownerId, session.runnerId))?.online) continue;
            }
            const ended = session.state === "failed";
            // Only a person can sign the tool in, and they were told once.
            if (session.state === "waiting" && (await needsSignIn(session.id))) continue;
            const since = (ended ? session.finishedAt : session.lastEventAt)?.getTime() ?? now;
            const retry = finishes.retryDue(row.finish, since, now);
            if (!retry || !(await mayRun(row.ownerId))) continue;
            if (ended && retry.count > finishes.RESTARTS_MAX) {
                const reason = "machine" as const;
                if (await saveFinish(session.id, row, { status: "stopped", reason, at: now }))
                    await noticeSessionFinish(session.id, "stopped", {
                        reason,
                        number: row.finish.number
                    });
                continue;
            }
            if (!(await saveFinish(session.id, row, { retry, at: now }))) continue;
            if (ended) {
                const { deliverIntoSession } = await import("@/lib/agents/session-deliver");
                await deliverIntoSession(session.id, row.ownerId, continuationText(row.goal));
                continue;
            }
            const { interruptSession } = await import("@/lib/agents/session-runtime");
            await interruptSession(session.id).catch(() => undefined);
            await sendGoalTurn(session.id, row.ownerId, row.goal);
        } catch (error) {
            console.error(`[agent-session] ${session.id}: stuck work was not picked up`, error);
        }
    }
}

/** Why the goal ended without being met; null when it was. */
function shortfall(goal: PolarGoal): finishes.FinishReason | null {
    if (goal.status === "met") return null;
    if (goal.verdict === "usage") return "usage";
    if (goal.status === "limit" || goal.status === "impossible") return goal.status;
    return "idle";
}

async function ship(sessionId: string, row: FinishRow): Promise<void> {
    const session = await sessionViewById(sessionId);
    if (!session) return;
    const short = shortfall(row.goal);
    const stop = async (reason: finishes.FinishReason, number = row.finish.number) => {
        if (
            !(await saveFinish(sessionId, row, {
                status: "stopped",
                reason,
                number,
                at: Date.now()
            }))
        )
            return;
        // An always-on agent that found nothing to change has no news.
        if (
            reason === "noChanges" &&
            (await prisma.polarAgentRun.count({ where: { userId: row.ownerId, sessionId } })) > 0
        )
            return;
        await noticeSessionFinish(sessionId, "stopped", { reason, number });
    };
    const push = await review.sessionPushSetting(sessionId);

    if (row.finish.mode === "branch") {
        if (review.shipBlocked(session, push)) return stop("push");
        const pushed = await review.shipDeps.push(session);
        // Asked again by the sweep: it may be a computer that is only away.
        if (pushed.kind === "kept" && pushed.reason === "unreachable") return;
        if (pushed.kind === "kept") return stop("push");
        if (short) return stop(short);
        if (await saveFinish(sessionId, row, { status: "saved", reason: null, at: Date.now() }))
            await noticeSessionFinish(sessionId, "saved", { reason: null, number: null });
        return;
    }

    const result = await review.openSessionPullRequest(
        session,
        push,
        await pullDraft(sessionId, row.ownerId, session.title, row.goal, short),
        { ...review.shipDeps, token: (owner) => review.pullRequestToken(row.ownerId, owner) }
    );
    if (result.kind === "refused" && result.pushReason === "unreachable") return;
    if (result.kind === "refused")
        return stop(
            short ??
                (result.reason === "noChanges"
                    ? "noChanges"
                    : result.reason === "github" || result.reason === "missing"
                      ? "github"
                      : "push")
        );
    const number = result.pull.number;
    if (short) return stop(short, number);
    const saved = await saveFinish(sessionId, row, {
        status: result.pull.state === "merged" ? "merged" : "opened",
        reason: null,
        number,
        at: Date.now()
    });
    // The pull request is the result, so its person hears now and not at the
    // next time GitHub is read. Told once per pull request, whoever tells it.
    if (saved && row.finish.mode === "pull" && result.pull.state === "open" && !result.pull.draft)
        await noticeSessionPull(sessionId, "pr_ready", { prNumber: number });
}

/** The pull request's words, in the language of whoever started the session. */
async function pullDraft(
    sessionId: string,
    ownerId: string,
    title: string,
    goal: PolarGoal,
    short: finishes.FinishReason | null
): Promise<{ title: string; body: string }> {
    const { wordsFor } = await import("@/lib/notifications/notice-words");
    const [t, first, base] = await Promise.all([
        wordsFor(ownerId, "agents"),
        prisma.agentSessionMessage.findFirst({
            where: { sessionId, role: "user" },
            orderBy: { createdAt: "asc" },
            select: { body: true }
        }),
        appBaseUrl()
    ]);
    const draft = review.pullRequestDraft({
        title,
        prompt: first?.body ?? null,
        sessionUrl: `${base.replace(/\/+$/, "")}${polarSessionHref(sessionId)}`,
        words: {
            fallbackTitle: t("session.ship.draftTitle"),
            asked: t("session.ship.draftAsked"),
            openedFrom: (url) => t("session.ship.draftFrom", { url })
        }
    });
    if (!short) return draft;
    const why = [t("session.ship.draftUnfinished"), goal.reason].filter(Boolean).join(" ");
    return { ...draft, body: `${why}\n\n${draft.body}` };
}

/** GitHub's answers a merge is decided on. */
async function mergeFacts(
    sessionId: string,
    row: FinishRow,
    owner: string,
    repo: string,
    token: string
): Promise<{ facts: finishes.MergeFacts; sha: string } | null> {
    const number = row.finish.number!;
    const [pull, checks, stored] = await Promise.all([
        github.readPullRequest(owner, repo, number, token),
        github.pullRequestChecks(owner, repo, number, token),
        prisma.sessionPullFacts.findFirst({
            where: { sessionId, number },
            select: { review: true, unresolvedComments: true }
        })
    ]);
    if (!pull || !checks) return null;
    const passes = await prisma.sessionReview.findMany({
        where: { sessionId, number, headSha: checks.sha },
        orderBy: { startedAt: "desc" },
        take: 1,
        select: { state: true, verdict: true }
    });
    const tally = checksTally(checks.checks);
    return {
        sha: checks.sha,
        facts: {
            state: pull.state,
            draft: pull.draft,
            mergeState: checks.mergeableState,
            pending: tally.pending,
            failed: tally.failed,
            changesRequested:
                stored?.review === "changes_requested" ||
                passes[0]?.verdict === "changes_requested",
            openThreads: stored?.unresolvedComments ?? 0,
            reviewing: passes[0]?.state === "running",
            busy: BUSY.has(row.state)
        }
    };
}

/** Which way to merge, in the order tried: a repository may allow only some. */
const METHODS: readonly github.MergeMethod[] = ["squash", "merge", "rebase"];

/**
 * After GitHub reported a session's pull request: merge it when the task was
 * to, follow it to its end otherwise. Called for every stored observation,
 * webhook or poll. Never throws.
 */
export async function followFinish(sessionId: string, repoFullName: string): Promise<void> {
    try {
        const row = await finishRow(sessionId);
        if (row?.finish.status !== "opened" || !row.finish.number) return;
        const [owner, repo] = repoFullName.split("/");
        if (!owner || !repo) return;
        const token = await review.pullRequestToken(row.ownerId, owner);
        if (!token) return;
        const read = await mergeFacts(sessionId, row, owner, repo, token);
        if (!read) return;
        const number = row.finish.number;
        const step = finishes.mergeStep(row.finish, read.facts, row.goal.deadline, Date.now());
        const stop = async (reason: finishes.FinishReason) => {
            if (await saveFinish(sessionId, row, { status: "stopped", reason, at: Date.now() }))
                await noticeSessionFinish(sessionId, "stopped", { reason, number });
        };
        if (step === "merged" || step === "closed") {
            await saveFinish(sessionId, row, { status: step, at: Date.now() });
            return;
        }
        // A pull request that was all that was asked for waits for its person.
        if (row.finish.mode !== "merge") return;
        // A commit seen for the first time, whoever pushed it: its checks may
        // not have registered yet, so green says nothing about it.
        if (row.finish.head !== read.sha) {
            await saveFinish(sessionId, row, { head: read.sha, at: Date.now() });
            return;
        }
        if (step === "wait") return;
        if (step === "late" || step === "protected") return stop(step);
        if ((await review.sessionPushSetting(sessionId)) === "disabled") return stop("push");
        if (step === "update") {
            // Claimed first: the checks start again on the commit this makes.
            const at = Date.now();
            if (!(await saveFinish(sessionId, row, { at }))) return;
            if (
                (await github.updatePullRequestBranch(owner, repo, number, read.sha, token)) !==
                "refused"
            )
                return;
            const claimed = { ...row, finish: { ...row.finish, at } };
            if (
                await saveFinish(sessionId, claimed, {
                    status: "stopped",
                    reason: "behind",
                    at: Date.now()
                })
            )
                await noticeSessionFinish(sessionId, "stopped", { reason: "behind", number });
            return;
        }
        for (const method of METHODS) {
            const merged = await github.mergePullRequest(
                owner,
                repo,
                number,
                { method, sha: read.sha },
                token
            );
            if (merged.ok) {
                await saveFinish(sessionId, row, { status: "merged", at: Date.now() });
                return;
            }
            if (merged.reason === "notAllowed") return stop("refused");
            // The head moved, or GitHub was away: the next report decides again.
            if (merged.reason !== "notMergeable") return;
        }
    } catch (error) {
        console.error(
            `[agent-session] ${sessionId}: the pull request could not be followed`,
            error
        );
    }
}
