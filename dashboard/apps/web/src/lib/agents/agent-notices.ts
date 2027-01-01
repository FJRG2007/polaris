/**
 * Telling somebody that an agent needs them, finished, or ended.
 *
 * Running an agent in the background is only worth it if nobody has to watch
 * it, so the moments that need a person - a question, a permission prompt, a run
 * that finished, a session that died or whose work could not be pushed - land
 * in the bell. Each notice links to the session or run it is about, and the
 * "needs you" one is answered rather than left standing: it is marked read the
 * moment the session moves on or its page is opened.
 *
 * Nothing here throws at its caller. A notice is a side effect, and a hook
 * report or a Stop must not fail because the bell did.
 */

import { prisma } from "@polaris/db";
import { readGoal } from "@/lib/polar/goals";
import { finishActive, type FinishReason } from "@/lib/polar/finish";
import { notify, pushNotice } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import { publishApproval } from "@/lib/notifications/approval-feed";
import type { PushAction } from "@/lib/notifications/web-push";
import { sessionReplyHref, sessionViewSubject } from "@/lib/notifications/view-subject";

export const WAITING_EVENT = "agent.waiting";

/** A permission prompt pushed with Allow and Deny on it: its own switch in
 *  Settings, apart from the "needs you" notice the bell keeps. */
export const APPROVAL_EVENT = "agent.approval";

/** One notification per session on a device: a later push replaces the earlier. */
export function sessionPushTag(sessionId: string): string {
    return `agent-session:${sessionId}`;
}

/**
 * The same session opened in Polar's Code side. Also what a tab showing the
 * session reports to presence, so an alert about it rings no device while it
 * is in front of its owner.
 */
export function polarSessionHref(sessionId: string): string {
    return sessionViewSubject(sessionId);
}

/** The route a notification's button answers a permission prompt through. */
const PERMISSION_ANSWER_URL = "/api/agents/sessions/permission";

/** The words on each button, from the owner's `notices` catalog. */
const CHOICE_WORDS = {
    allow: "agents.permissionAllow",
    deny: "agents.permissionDeny",
    always: "agents.permissionAlways"
} as const;
const REPLY_WORD = "agents.reply";

/**
 * The buttons pushed with a session that needs its owner. A permission prompt
 * is answered on the notification itself; "Always" last, so a device that
 * draws only two buttons keeps the two that answer this prompt alone. A
 * question or a plan is answered in words, so it gets Answer, which opens the
 * session with the cursor in the reply box. A device that draws no buttons
 * opens the session from the notification either way. Pure.
 */
export function sessionPushActions(
    sessionId: string,
    words: (key: (typeof CHOICE_WORDS)[keyof typeof CHOICE_WORDS] | typeof REPLY_WORD) => string,
    prompt: { requestId: string } | null
): PushAction[] {
    if (!prompt)
        return [{ action: "reply", title: words(REPLY_WORD), href: sessionReplyHref(sessionId) }];
    return (["allow", "deny", "always"] as const).map((choice) => ({
        action: choice,
        title: words(CHOICE_WORDS[choice]),
        request: { url: PERMISSION_ANSWER_URL, body: { requestId: prompt.requestId, choice } }
    }));
}

/** The page a run's notices point at. */
export function runHref(runId: string): string {
    return `/polar/code-review/runs?run=${runId}`;
}

interface SessionSubject {
    id: string;
    title: string;
    ownerId: string | null;
}

/** Muted from the workbench, which keeps the list with the owner's layout. */
async function mutedBy(userId: string, sessionId: string): Promise<boolean> {
    try {
        const row = await prisma.polarWorkbench.findUnique({
            where: { userId },
            select: { layout: true }
        });
        const muted = (row?.layout as { muted?: unknown } | null)?.muted;
        return Array.isArray(muted) && muted.includes(sessionId);
    } catch {
        // Unread, the notice goes: silence is what somebody has to ask for.
        return false;
    }
}

/** `mutable` is a notice muting the session silences: not one about work or
 *  machines that would be lost unheard. */
async function sessionSubject(
    sessionId: string,
    mutable = false
): Promise<SessionSubject | null> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: {
            id: true,
            title: true,
            startedById: true,
            repo: { select: { ownerId: true } }
        }
    });
    if (!row) return null;
    // The person who started it first: a repository's owner may be an account
    // that never opened this session, and the one waiting is whoever did.
    const ownerId = row.startedById ?? row.repo?.ownerId ?? null;
    if (mutable && ownerId && (await mutedBy(ownerId, row.id))) return null;
    return { id: row.id, title: row.title, ownerId };
}

function quietly(what: string, error: unknown): void {
    console.error(`polaris: could not raise the agent notice for ${what}:`, error);
}

/** Work left to finish on its own answers its own prompts a moment later, so
 *  nobody is woken for one. A sign-in is the exception: only a person can. */
async function answersItself(sessionId: string): Promise<boolean> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: {
            goal: true,
            events: { orderBy: { createdAt: "desc" }, take: 1, select: { kind: true } }
        }
    });
    if (!finishActive(readGoal(row?.goal)?.finish)) return false;
    return row?.events?.[0]?.kind !== "signin.needed";
}

/**
 * The session started waiting on its owner.
 *
 * Once per waiting episode: the claim on `waitingNotifiedAt` is what makes a
 * burst of permission prompts one notice, and it is a conditional write so two
 * hook reports arriving together cannot both win it.
 */
export async function noticeSessionWaiting(sessionId: string): Promise<void> {
    try {
        if (await answersItself(sessionId)) return;
        const claimed = await prisma.agentSession.updateMany({
            where: { id: sessionId, waitingNotifiedAt: null },
            data: { waitingNotifiedAt: new Date() }
        });
        if (claimed.count === 0) return;
        const subject = await sessionSubject(sessionId, true);
        if (!subject?.ownerId) return;
        const t = await wordsFor(subject.ownerId, "notices");
        await notify({
            userId: subject.ownerId,
            event: WAITING_EVENT,
            title: t("agents.waitingTitle", { session: subject.title }),
            body: t("agents.waitingBody"),
            href: polarSessionHref(subject.id),
            actionRequired: true,
            metadata: { sessionId: subject.id },
            push: {
                tag: sessionPushTag(subject.id),
                requireInteraction: true,
                actions: sessionPushActions(subject.id, t, null)
            }
        });
    } catch (error) {
        quietly(`session ${sessionId} waiting`, error);
    }
}

/**
 * The session is no longer waiting, or its owner opened it: the episode is
 * over. The claim is released so the next question is a new notice, and the
 * one already in the bell is marked answered.
 */
export async function clearSessionWaiting(sessionId: string, userId?: string): Promise<void> {
    try {
        await prisma.agentSession.updateMany({
            where: { id: sessionId, waitingNotifiedAt: { not: null } },
            data: { waitingNotifiedAt: null }
        });
        await prisma.notification.updateMany({
            where: {
                type: WAITING_EVENT,
                href: polarSessionHref(sessionId),
                ...(userId ? { userId } : {}),
                OR: [{ readAt: null }, { actionRequired: true }]
            },
            data: { readAt: new Date(), actionRequired: false }
        });
    } catch (error) {
        quietly(`session ${sessionId} answered`, error);
    }
}

/**
 * Mark the "needs you" notice read because its page was opened, without ending
 * the episode: the session is still waiting, and opening it is not the same as
 * answering it, so another prompt in the same wait stays quiet.
 */
export async function readSessionWaiting(sessionId: string, userId: string): Promise<void> {
    try {
        await prisma.notification.updateMany({
            where: { type: WAITING_EVENT, href: polarSessionHref(sessionId), userId, readAt: null },
            data: { readAt: new Date() }
        });
    } catch (error) {
        quietly(`session ${sessionId} opened`, error);
    }
}

/**
 * A permission prompt Polaris can answer: pushed to the owner's devices with
 * Allow and Deny on the notification itself, in place of the "needs you" one.
 * The bell already holds that one, so no second row is written.
 */
export async function pushPermissionRequest(
    sessionId: string,
    requestId: string,
    detail: string,
    /** A question or a plan is answered on the session, not with a button. */
    buttons = true
): Promise<void> {
    try {
        const subject = await sessionSubject(sessionId, true);
        if (!subject?.ownerId) return;
        // The same never / in background / always their bell follows.
        const read = await import("@/lib/polar/notice-choice-read");
        const choice = await read.polarNoticeChoice(subject.ownerId, buttons ? APPROVAL_EVENT : WAITING_EVENT);
        if (choice === "never" || (choice === "background" && read.polarInFront(subject.ownerId))) return;
        const t = await wordsFor(subject.ownerId, "notices");
        if (buttons) {
            const notice = {
                userId: subject.ownerId,
                sessionId: subject.id,
                requestId,
                title: t("agents.permissionTitle", { session: subject.title }),
                body: detail || t("agents.waitingBody")
            };
            publishApproval(notice);
            // Loaded on use: Apple's push is no part of raising a notice.
            void import("@/lib/mobile/voip-push").then((push) => push.pushApprovalToIphones(notice));
        }
        await pushNotice({
            userId: subject.ownerId,
            // A question or a plan is the agent needing input, not an approval.
            event: buttons ? APPROVAL_EVENT : WAITING_EVENT,
            title: t("agents.permissionTitle", { session: subject.title }),
            body: detail || t("agents.waitingBody"),
            href: polarSessionHref(subject.id),
            push: {
                tag: sessionPushTag(subject.id),
                requireInteraction: true,
                actions: sessionPushActions(subject.id, t, buttons ? { requestId } : null)
            }
        });
    } catch (error) {
        quietly(`session ${sessionId} permission`, error);
    }
}

/** Why a session ended without anybody pressing Stop. */
export type EndedReason = "failed" | "silent" | "exited";

const ENDED_BODY = {
    failed: "agents.failedBody",
    silent: "agents.silentBody",
    exited: "agents.exitedBody"
} as const;

export async function noticeSessionEnded(sessionId: string, reason: EndedReason): Promise<void> {
    try {
        const subject = await sessionSubject(sessionId, true);
        if (!subject?.ownerId) return;
        const t = await wordsFor(subject.ownerId, "notices");
        await notify({
            userId: subject.ownerId,
            event: "agent.ended",
            title: t("agents.endedTitle", { session: subject.title }),
            body: t(ENDED_BODY[reason]),
            href: polarSessionHref(subject.id),
            level: reason === "exited" ? "info" : reason === "failed" ? "danger" : "warning",
            metadata: { sessionId: subject.id, reason },
            push: { tag: sessionPushTag(subject.id) }
        });
    } catch (error) {
        quietly(`session ${sessionId} ended`, error);
    }
}

/** What happened to a session's pull request that its owner hears about. */
export type PullNoticeKind = "ci_failed" | "pr_ready" | "pr_merged";

const PULL_NOTICES = {
    ci_failed: {
        event: "agent.ci.failed",
        title: "agents.ciFailedTitle",
        body: "agents.ciFailedBody",
        level: "danger"
    },
    pr_ready: {
        event: "agent.pr.ready",
        title: "agents.prReadyTitle",
        body: "agents.prReadyBody",
        level: "info"
    },
    pr_merged: {
        event: "agent.pr.merged",
        title: "agents.prMergedTitle",
        body: "agents.prMergedBody",
        level: "success"
    }
} as const;

/**
 * Tell a session's owner its pull request failed its checks, became ready, or
 * was merged. Called from the GitHub webhook (`session-pull-notices`) and by
 * anything else that learns those facts about a session.
 *
 * Once per pull request for ready and merged, and once per commit for failed
 * checks: GitHub sends one failure per check suite, and three suites failing
 * on one push is one thing to go and fix.
 */
export async function noticeSessionPull(
    sessionId: string,
    kind: PullNoticeKind,
    detail: { prNumber: number; headSha?: string | null }
): Promise<void> {
    try {
        const subject = await sessionSubject(sessionId, true);
        if (!subject?.ownerId) return;
        const words = PULL_NOTICES[kind];
        const t = await wordsFor(subject.ownerId, "notices");
        const number = detail.prNumber;
        const once = kind === "ci_failed" ? (detail.headSha ?? number) : number;
        await notify({
            userId: subject.ownerId,
            event: words.event,
            title: t(words.title, { session: subject.title }),
            body: t(words.body, { number }),
            href: polarSessionHref(subject.id),
            level: words.level,
            metadata: { sessionId: subject.id, prNumber: number, kind },
            dedupKey: `${words.event}:${subject.id}:${once}`,
            push: { tag: sessionPushTag(subject.id) }
        });
    } catch (error) {
        quietly(`session ${sessionId} pull request`, error);
    }
}

/**
 * Work left to finish on its own ended without a pull request to announce it:
 * the branch is up, or it stopped and needs its person (`session-finish.ts`).
 */
export async function noticeSessionFinish(
    sessionId: string,
    outcome: "saved" | "stopped",
    detail: { reason: FinishReason | null; number: number | null }
): Promise<void> {
    try {
        const subject = await sessionSubject(sessionId, true);
        if (!subject?.ownerId) return;
        const t = await wordsFor(subject.ownerId, "notices");
        const why = detail.reason ? t(`agents.finish.${detail.reason}`) : t("agents.finish.saved");
        const opened = detail.number ? t("agents.finish.opened", { number: detail.number }) : "";
        await notify({
            userId: subject.ownerId,
            event: "agent.ended",
            title: t(
                outcome === "saved" ? "agents.finish.savedTitle" : "agents.finish.stoppedTitle",
                {
                    session: subject.title
                }
            ),
            body: [why, opened].filter(Boolean).join(" "),
            href: polarSessionHref(subject.id),
            level: outcome === "saved" ? "success" : "warning",
            metadata: { sessionId: subject.id, reason: detail.reason },
            push: { tag: sessionPushTag(subject.id) }
        });
    } catch (error) {
        quietly(`session ${sessionId} finish`, error);
    }
}

/** The session ended with work Polaris could not push, so it kept the machine. */
export async function noticeWorkKept(sessionId: string, branch: string): Promise<void> {
    try {
        const subject = await sessionSubject(sessionId);
        if (!subject?.ownerId) return;
        const t = await wordsFor(subject.ownerId, "notices");
        await notify({
            userId: subject.ownerId,
            event: "agent.work",
            title: t("agents.workKeptTitle", { session: subject.title }),
            body: t("agents.workKeptBody", { branch }),
            href: polarSessionHref(subject.id),
            actionRequired: true,
            metadata: { sessionId: subject.id, branch }
        });
    } catch (error) {
        quietly(`session ${sessionId} work`, error);
    }
}

/** One notice about a session's machine and its time limit. */
async function noticeMachineTime(
    sessionId: string,
    words: (t: Awaited<ReturnType<typeof wordsFor>>, session: string) => { title: string; body: string }
): Promise<void> {
    try {
        const subject = await sessionSubject(sessionId);
        if (!subject?.ownerId) return;
        const t = await wordsFor(subject.ownerId, "notices");
        await notify({
            userId: subject.ownerId,
            event: "agent.work",
            ...words(t, subject.title),
            href: polarSessionHref(subject.id),
            metadata: { sessionId: subject.id }
        });
    } catch (error) {
        quietly(`session ${sessionId} time limit`, error);
    }
}

/** Its machine reaches the longest it may run in a few minutes. */
export function noticeMachineEnding(sessionId: string): Promise<void> {
    return noticeMachineTime(sessionId, (t, session) => ({
        title: t("agents.machineEndingTitle", { session }),
        body: t("agents.machineEndingBody")
    }));
}

/** Its machine ended at the longest it may run, its work saved first. */
export function noticeMachineEnded(sessionId: string, hours: number): Promise<void> {
    return noticeMachineTime(sessionId, (t, session) => ({
        title: t("agents.machineEndedTitle", { session }),
        body: t("agents.machineEndedBody", { hours })
    }));
}

/** The kept work was pushed or discarded: nothing is waiting on anybody now. */
export async function clearWorkKept(sessionId: string): Promise<void> {
    try {
        await prisma.notification.updateMany({
            where: {
                type: "agent.work",
                href: polarSessionHref(sessionId),
                OR: [{ readAt: null }, { actionRequired: true }]
            },
            data: { readAt: new Date(), actionRequired: false }
        });
    } catch (error) {
        quietly(`session ${sessionId} work settled`, error);
    }
}

/** A background run finished. A canceled one is not news: somebody pressed it. */
export async function noticeRunFinished(
    runId: string,
    state: "succeeded" | "failed"
): Promise<void> {
    try {
        const run = await prisma.agentRun.findUnique({
            where: { id: runId },
            select: {
                id: true,
                startedById: true,
                repo: { select: { ownerId: true, repoFullName: true } }
            }
        });
        if (!run) return;
        const userId = run.startedById ?? run.repo.ownerId;
        if (!userId) return;
        const t = await wordsFor(userId, "notices");
        const repo = run.repo.repoFullName;
        await notify({
            userId,
            event: state === "succeeded" ? "agent.run.succeeded" : "agent.run",
            title:
                state === "succeeded"
                    ? t("agents.runSucceededTitle", { repo })
                    : t("agents.runFailedTitle", { repo }),
            body: state === "succeeded" ? t("agents.runSucceededBody") : t("agents.runFailedBody"),
            href: runHref(run.id),
            level: state === "succeeded" ? "success" : "danger",
            metadata: { runId: run.id, state },
            // Each run has its own link, so without this every one was a new
            // alert: a repository failing over and over is one, counted.
            dedupKey: `agent.run:${state}:${repo}`
        });
    } catch (error) {
        quietly(`run ${runId}`, error);
    }
}

/** The account's automatic runs were paused because the provider ran out of credit. */
export async function noticeRunsPausedForCredit(ownerId: string, runId: string): Promise<void> {
    try {
        const t = await wordsFor(ownerId, "notices");
        await notify({
            userId: ownerId,
            event: "agent.run",
            title: t("agents.pausedCreditsTitle"),
            body: t("agents.pausedCreditsBody"),
            // The run that ran out, which says which provider and model.
            href: runHref(runId),
            level: "danger",
            actionRequired: true,
            metadata: { runId, paused: "credits" }
        });
    } catch (error) {
        quietly(`credit pause after run ${runId}`, error);
    }
}
