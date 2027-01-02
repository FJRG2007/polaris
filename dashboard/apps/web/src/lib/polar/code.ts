/**
 * Polar's Code side: the person's agent sessions, read for the sidebar, and
 * the start and reply that go with them. Asked through `/api/polar/code/*`.
 *
 * Code work in Polar is an Agents session - the harness, the repository, the
 * branch - and never an answer from the chat model. So everything here is the
 * Agents app's own actions, asked only once this account is known to hold the
 * permission: those actions send somebody without it to another page, which a
 * panel open beside some other screen must never do.
 *
 * The labels are translated here rather than in the browser so the panel does
 * not have to carry the whole Agents catalog onto every page.
 */

import { THREAD_PAGE, THREAD_PAGES_MAX } from "@/lib/polar/thread-depth";
import { continuationText } from "@/lib/polar/goals";
import { ownsSavedMachine, startingFrom } from "@/lib/agents/machine/saved-image";
import { sendOnce } from "@/lib/polar/sent-once";
import { jobNotesOf } from "@/lib/polar/job-notes";
import { NOTED_JOBS, withNote } from "@/lib/polar/job-notes-shared";
import { pausedSessionIds } from "@/lib/agents/machine/db";
import { MODEL_GROUP_PROVIDER } from "@/lib/polar/groups/shared";
import * as codeMessages from "@/lib/polar/code-messages";
import { turnStop, type TurnStop } from "@/lib/polar/turn-stops";
import * as search from "@/lib/agents/session-search";
import * as agentShelf from "@/lib/agents/shelf";
import * as steps from "@/lib/polar/code-steps";
import * as core from "@polaris/core";
import { repoAgentFiles, type RepoAgentFile } from "@/lib/polar/agents/repo-agents";
import { z } from "zod";
import { placeAttachments } from "@/lib/agents/session-runtime";
import { ATTACHMENTS_DIR, attachmentFileName, sessionAttachmentsFor } from "@/lib/agents/session-attachments";
import { afterResponse } from "@/lib/after-response";
import { getTranslations } from "@/lib/i18n/request";
import { GOAL_CONDITION_MAX, readGoal, type PolarGoal } from "@/lib/polar/goals";
import { finishModeSchema, type FinishMode } from "@/lib/polar/finish";
import { clearSessionGoal, setSessionGoal, changeSessionGoal } from "@/lib/agents/session-goal";
import { changeFinish, nudgeFinish, startFinish } from "@/lib/agents/session-finish";
import { prisma } from "@polaris/db";
import * as acpProviders from "@/lib/agents/acp/providers";
import * as acpHandoff from "@/lib/agents/acp/handoff";
import { polarCredentialFor } from "@/lib/polar/access";
import {
    githubApiToken,
    githubAppInstallationToken,
    githubAppInstallUrl,
    listOpenIssues,
    readIssueRef,
    listRepoBranches,
    readIssue,
    repoDefaultBranch,
    type RepoIssue
} from "@/lib/github-service";
import { agentSkills, listSkills } from "@/lib/polar/skills/store";
import { agentFor } from "@/lib/polar/agents/store";
import { prepareSpare, spareTaskSchema } from "@/lib/agents/session-prepare";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { agentTaskPrompt } from "@/lib/polar/agents/shared";
import type { PermissionRule } from "@/lib/polar/agents/permissions";
import { codeComposerFor, type CodeComposer } from "@/lib/polar/agents/composer-agents";
import { resolvedStart } from "@/lib/polar/agents/resolve-start";
import { codePickSchema, liveSourceFor } from "@/lib/polar/agents/code-sources";
import { listComputers } from "@/lib/computers/computer-service";
import { placeOf } from "@/lib/polar/code-place";
import { codeStartersSchema, starterPrompt, type StarterSkill } from "@/lib/polar/code-starters";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { userHasManage, type SessionUser } from "@/lib/session";
import { sessionCursor } from "@/lib/agents/session-cursor";
import { priceSlugs, storedContextParts, type ContextParts } from "@/lib/agents/session-usage";
import * as promptQueue from "@/lib/agents/session-prompt-queue";
import * as transcript from "@/lib/polar/code-transcript";
import { getCatalogModel } from "@/lib/agents/model-catalog";
import {
    dedupeCodeRows,
    KEPT_MOST,
    POLAR_CODE_PAGE,
    polarCodeEditSchema,
    polarCodeInterruptSchema,
    polarCodeQueueSchema,
    polarCodeSubagentSchema,
    threadEvents,
    withoutEchoes
} from "@/lib/polar/code-history";
import { agentText, SESSION_EVENT_KEYS, sessionStateWord } from "@/lib/agents/words";
import { lastChangeAt, lastToolAt, shownSessionBranch } from "@/lib/agents/session-branch";
import * as repoOptions from "@/lib/agents/repo-options";
import * as reachable from "@/lib/agents/reachable-repos";
import { githubRepoOf } from "@/lib/agents/repo-ref";
import { githubCredentialsForUser } from "@/lib/github-access";
import { connectPickedRepo } from "@/lib/agents/pick-repo";
import type { GithubInstallGap } from "@/lib/github-app-reach";
import {
    getSession,
    hideSessionFromPolar,
    hideSessionsFromPolar,
    pinSessionsInPolar,
    renameSession,
    sessionSubagentEvents,
    subagentTranscriptRef,
    type SessionView
} from "@/lib/agents/session-service";
import { subagentTreeFromEvents, type SubagentNode } from "@/lib/agents/session-subagents";
import { scrubOutput } from "@/lib/polar/live/shape";
import { maskEntries } from "@/lib/polar/secret-mask";
import { withCodeMentions } from "@/lib/polar/menu/code";
import { readSubagentTranscript, type SubagentTranscriptAnswer } from "@/lib/agents/session-files";
import { keepSpare } from "@/lib/agents/session-spares";
import { queuePosition } from "@/lib/agents/session-queue";
import { capacityRefusal, sessionCapacity } from "@/lib/agents/session-capacity";
import { pendingPermission, type PendingPermission } from "@/lib/agents/session-permissions";
import { storedTodos, type SessionTodo } from "@/lib/agents/session-asks";
import { awaitingSignIn } from "@/lib/agents/signin-prompts";
import { lastTurnRefused, refusedAccountName } from "@/lib/agents/signin-refusal";
import {
    forkSessionAction,
    reopenSessionAs,
    interruptSessionAction,
    listSessionsAction,
    promptSessionAction,
    setSessionModeAction,
    setSessionSurfaceAction,
    setSessionEffortAction,
    setSessionFastAction,
    sessionAccountsAction,
    switchSessionAccountAction,
    switchSessionAgentAction,
    setSessionModelAction,
    sessionChoicesAction,
    sessionDetailAction,
    startSessionAction,
    stopSessionAction
} from "@/components/agents/sessions/actions";

/** What this account may do on the Code side: nothing, read sessions, or start them. */
export type PolarCodeAccess = "none" | "read" | "manage";

export interface PolarCodeRow {
    readonly id: string;
    readonly title: string;
    /** `owner/name`, or empty for a workspace with nothing checked out. */
    readonly repo: string;
    readonly branch: string;
    readonly state: core.AgentSessionState;
    readonly stateLabel: string;
    /** Whether it can still be told something. */
    readonly live: boolean;
    readonly createdAt: string;
    /** The agent it runs, by catalog id, and when it last did something. A
     *  list cached before they were read has neither. */
    readonly cli?: string;
    readonly lastAt?: string;
    /** Set while the person keeps it pinned. */
    readonly pinnedAt?: string | null;
    /** The pull request it opened. */
    readonly pull?: { readonly number: number; readonly url: string } | null;
    /** Its machine is asleep. */
    readonly asleep?: boolean;
    /** Its latest turn ended in an error. */
    readonly turnFailed?: boolean;
    /** The person stopped its latest turn. */
    readonly interrupted?: boolean;
    /** Something it left running in the background is still running. */
    readonly watching?: boolean;
    /** A schedule or another session started it, not the person. */
    readonly automated?: boolean;
    /** Where it runs: `polaris`, `computer`, or a server's name. */
    readonly machine?: string;
}

export interface PolarCodeOverview {
    readonly access: PolarCodeAccess;
    /** A page of the person's own sessions, newest first, each task once. */
    readonly sessions: readonly PolarCodeRow[];
    /** Where the next page starts, or null on the last one. */
    readonly next: string | null;
}

export interface PolarCodeEntry {
    /** Stable across reads: a message's own row id, an event's kind and time. */
    readonly id: string;
    readonly at: string;
    /** A message somebody said, a line of what the agent did, or one of its
     *  tool calls. */
    readonly type: "message" | "event" | "tool" | "thinking";
    readonly role: string;
    readonly text: string;
    readonly detail: string;
    /** The call, its result and its state, on a `tool` entry. */
    readonly step?: steps.CodeToolStep;
}

export interface PolarCodeThread {
    readonly session: PolarCodeRow;
    readonly entries: readonly PolarCodeEntry[];
    readonly error: string | null;
    /** The session as the Agents app has it, for the workspace beside the
     *  thread - its changes and its terminal read from this. */
    readonly view: SessionView;
    /** Whether this reader may steer it: the terminal and the files are only
     *  offered to somebody who could start a session. */
    readonly canManage: boolean;
    /** Whether this reader started it: only they may see a masked value. Absent
     *  on a thread cached before masking. */
    readonly starter?: boolean;
    /** The agent's question waiting on an answer, for somebody who may steer
     *  the session; null when nothing is waiting. */
    readonly permission: PendingPermission | null;
    /** What the sessions this one started are waiting on, answerable here. */
    readonly childAsks?: readonly ChildAsk[];
    /** Older messages than these can still be read. */
    readonly hasEarlier?: boolean;
    /** How full the agent's context is, as its last turn reported it; null
     *  when no turn was read or the model's window is not known. `used` is
     *  the input side (fresh, cache reads, cache writes), the way Claude
     *  Code's own `used_percentage` counts it; `parts` splits the turn as the
     *  transcript reports it, null for a session read before it was kept. */
    readonly context: {
        readonly used: number;
        readonly window: number;
        readonly parts: ContextParts | null;
    } | null;
    /** The model the agent's last turn ran on, as its transcript names it;
     *  null before a turn was read. */
    readonly model: string | null;
    /** Messages typed mid-turn, waiting for it to end, oldest first. Only for
     *  somebody who may steer it; empty otherwise. */
    readonly waiting: readonly promptQueue.QueuedPrompt[];
    /** Whether a message sent mid-turn goes into the running turn (Chat);
     *  else "Send now" stops the turn and it goes next. Absent on a thread
     *  cached before it was read, which reads as not. */
    readonly steers?: boolean;
    /** The last turn stopped short of an answer (`turn-stops.ts`): out of
     *  steps or repeating itself, so the thread offers Continue; null when it
     *  did not, or something was said since. */
    readonly stopped?: TurnStop | null;
    /** The latest turn failed because the provider refused the account the
     *  agent signs in with: what to call that account (null when the session
     *  picked none). Only for somebody who may steer it; null otherwise. */
    readonly refusedSignIn: { readonly account: string | null } | null;
    /** The agent's name when its tool is sitting on its own sign-in screen, so
     *  the first prompt never reached it. Only for somebody who may steer it. */
    readonly signInNeeded?: string | null;
    /** Why a session that has not started is still waiting, and where it stands:
     *  the screen says so, with a Cancel, instead of a bare "Queued". Only for
     *  somebody who may steer it; null for a session that is not queued. */
    readonly queued: { readonly reason: string | null; readonly position: number | null } | null;
    /** The agent's todo list as it last wrote it; empty when it keeps none. */
    readonly todos: readonly SessionTodo[];
    /** The subagents its agent launched, oldest first, each with its steps;
     *  empty when it ran none or the tool does not report them. */
    readonly subagents: readonly PolarCodeSubagent[];
    /** The session's `/goal`, as last judged; null when it has none. */
    readonly goal: PolarGoal | null;
    /** When the agent last finished writing into its checkout, or null: the
     *  workspace re-reads its diffs and reloads its preview when this moves. */
    readonly lastEdit?: string | null;
    /** When the agent last finished any other tool, or null: the workspace
     *  looks at the checkout then, for writes a shell command made. */
    readonly lastTool?: string | null;
}

/** A subagent as the thread shows it. Without its transcript path, which names
 *  a folder on the agent's machine and is not shown anywhere. */
export type PolarCodeSubagent = Omit<SubagentNode, "transcriptPath">;

/** The session's subagent tree, or none when it cannot be read: a missing
 *  tree is never a reason to fail the thread. */
async function subagentsOf(sessionId: string): Promise<PolarCodeSubagent[]> {
    try {
        return subagentTreeFromEvents(await sessionSubagentEvents(sessionId)).map(
            ({ transcriptPath: _path, ...node }) => node
        );
    } catch (error) {
        console.error(`polar: could not read the subagents of ${sessionId}`, error);
        return [];
    }
}

async function todosOf(
    sessionId: string
): Promise<{ todos: SessionTodo[]; goal: PolarGoal | null }> {
    const row = await prisma.agentSession
        .findUnique({ where: { id: sessionId }, select: { todos: true, goal: true } })
        .catch(() => null);
    return { todos: storedTodos(row?.todos), goal: readGoal(row?.goal) };
}

/** The session's last reported size against its model's window (null when
 *  either is unknown), and the model that turn ran on. */
async function contextOf(
    sessionId: string
): Promise<{ context: PolarCodeThread["context"]; model: string | null }> {
    const row = await prisma.agentSession
        .findUnique({
            where: { id: sessionId },
            select: { contextTokens: true, contextModel: true, contextUsage: true }
        })
        .catch(() => null);
    const model = row?.contextModel || null;
    if (!row?.contextTokens || !model) return { context: null, model };
    const parts = storedContextParts(row.contextUsage);
    const used = parts ? parts.input + parts.cacheRead + parts.cacheWrite : row.contextTokens;
    for (const slug of priceSlugs(model)) {
        const found = await getCatalogModel(slug).catch(() => null);
        if (found && found.contextTokens > 0)
            return { context: { used, window: found.contextTokens, parts }, model };
    }
    return { context: null, model };
}

async function accessOf(user: SessionUser): Promise<PolarCodeAccess> {
    if (await userHasManage(user, "agents.manage")) return "manage";
    if (await userHasManage(user, "agents.read")) return "read";
    return "none";
}

function rowOf(
    t: NamespaceTranslator<"agents">,
    session: Parameters<typeof shownSessionBranch>[0] & {
        id: string;
        title: string;
        state: core.AgentSessionState;
        lastEventAt: string | null;
        createdAt: string;
        cli: string;
        pinnedAt?: string | null;
        pullRequest?: { number: number; url: string } | null;
        turnFailed?: boolean;
        turnInterrupted?: boolean;
        watching?: boolean;
        spawnedById?: string | null;
        place?: string;
        hostName?: string | null;
    },
    events: Parameters<typeof shownSessionBranch>[1] = []
): PolarCodeRow {
    return {
        id: session.id,
        title: session.title,
        repo: session.repoFullName,
        // None without a repository, and none until the session changed
        // something: a session that only talked has no branch worth naming.
        branch: shownSessionBranch(session, events),
        state: session.state,
        // Its message is being worked on from the moment it is sent.
        stateLabel: sessionStateWord(
            t,
            session.state === "starting" ? "working" : session.state,
            session.lastEventAt !== null
        ),
        live: !core.isSessionOver(session.state),
        createdAt: session.createdAt,
        cli: session.cli,
        lastAt: session.lastEventAt ?? session.createdAt,
        pinnedAt: session.pinnedAt ?? null,
        pull: session.pullRequest ?? null,
        turnFailed: session.turnFailed ?? false,
        interrupted: session.turnInterrupted ?? false,
        watching: session.watching ?? false,
        automated: Boolean(session.spawnedById),
        machine: session.place === "computer" ? "computer" : (session.hostName ?? "polaris")
    };
}

/** Of these sessions, the ones a schedule started by its own clock. */
async function scheduledSessionIds(ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const runs = await prisma.agentSessionScheduleRun.findMany({
        where: { sessionId: { in: [...ids] }, trigger: "schedule" },
        select: { sessionId: true },
        distinct: ["sessionId"]
    });
    return new Set(runs.flatMap((run) => (run.sessionId ? [run.sessionId] : [])));
}

/**
 * Whether Code is open to this account, and a page of its history when it is:
 * the sessions this person started, never every session on the repositories
 * they own. `after` is the `next` of the page before.
 */
export async function polarCodeOverview(
    user: SessionUser,
    after: string | null = null
): Promise<PolarCodeOverview> {
    const access = await accessOf(user);
    if (access === "none") return { access, sessions: [], next: null };
    // One more than a page, to know whether there is another.
    // The first page also has what is pinned or still going, however old.
    const [kept, list, t] = await Promise.all([
        after ? [] : listSessionsAction(KEPT_MOST, { mine: true, polar: true, kept: true }),
        listSessionsAction(POLAR_CODE_PAGE + 1, {
            mine: true,
            polar: true,
            ...(after ? { after } : {})
        }),
        getTranslations("agents")
    ]);
    const page = list.slice(0, POLAR_CODE_PAGE);
    const last = page.at(-1);
    const shown = [...page, ...kept];
    // A machine asleep says so, in place of what its session was last doing.
    const asleep = await pausedSessionIds(shown.map((session) => session.id));
    const words = asleep.size > 0 ? await getTranslations("polar") : null;
    const scheduled = await scheduledSessionIds(shown.map((session) => session.id));
    return {
        access,
        sessions: dedupeCodeRows(
            shown.map((session) => {
                const made = rowOf(t, session);
                const row = scheduled.has(session.id) ? { ...made, automated: true } : made;
                return words && asleep.has(session.id)
                    ? { ...row, asleep: true, stateLabel: words("machine.state.paused") }
                    : row;
            })
        ),
        // The last session read, not the last one listed: a repeat dropped from
        // the page must not be read again on the next.
        next: list.length > POLAR_CODE_PAGE && last ? sessionCursor(last) : null
    };
}

/**
 * The person's own sessions matching a search, a page at a time. Nothing for an
 * account Code is not open to, the same as the history.
 */
export async function polarCodeSearch(
    user: SessionUser,
    text: string,
    page: number
): Promise<{ results: search.SessionSearchHit[]; more: boolean }> {
    if ((await accessOf(user)) === "none") return { results: [], more: false };
    // The open workspace's sessions, the same as the history beside it.
    const shelf = agentShelf.agentShelfOrg(await agentShelf.openAgentShelf(user));
    if (!shelf) return { results: [], more: false };
    return search.searchSessions(user.id, text, page, shelf.orgId);
}

/** Why a session ended, in words, from the reason its tool reported. */
function endReason(t: NamespaceTranslator<"agents">, reason: string): string {
    if (reason === "prompt_input_exit") return t("session.events.endReason.prompt_input_exit");
    if (reason === "logout") return t("session.events.endReason.logout");
    return reason ? t("session.events.endReason.other") : "";
}

/** Why a queued session waits - the ceiling that is full, in the person's words -
 *  and where it stands in their queue. Read live, so it follows what frees. */
async function queuedReason(
    t: NamespaceTranslator<"agents">,
    userId: string,
    sessionId: string
): Promise<NonNullable<PolarCodeThread["queued"]>> {
    const [refusal, position] = await Promise.all([
        sessionCapacity(userId)
            .then(capacityRefusal)
            .catch(() => null),
        queuePosition(sessionId).catch(() => null)
    ]);
    return { reason: refusal ? agentText(t, refusal) : null, position };
}

/** A request a session this one started is held on. */
export interface ChildAsk {
    readonly sessionId: string;
    readonly title: string;
    readonly permission: PendingPermission;
}

/** The most children's requests drawn on their parent at once. */
const CHILD_ASKS_MAX = 5;

/** The open requests of the live sessions this person started from `parentId`,
 *  the longest waiting children first. Only their own: answering one is the
 *  same check as answering it on its own screen. */
async function childAsksOf(userId: string, parentId: string): Promise<ChildAsk[]> {
    const children = await prisma.agentSession.findMany({
        where: {
            startedById: userId,
            OR: [{ spawnedById: parentId }, { parentId }],
            state: { notIn: ["stopped", "failed"] }
        },
        orderBy: { createdAt: "asc" },
        take: 50,
        select: { id: true, title: true }
    });
    if (children.length === 0) return [];
    const open = await prisma.agentPermissionRequest.findMany({
        where: { sessionId: { in: children.map((child) => child.id) }, status: "pending" },
        orderBy: { createdAt: "asc" },
        take: CHILD_ASKS_MAX,
        distinct: ["sessionId"],
        select: { sessionId: true }
    });
    const asks = await Promise.all(
        open.map(async ({ sessionId }) => {
            const permission = await pendingPermission(sessionId);
            const title = children.find((child) => child.id === sessionId)?.title ?? "";
            return permission ? { sessionId, title, permission } : null;
        })
    );
    return asks.filter((ask): ask is ChildAsk => ask !== null);
}

/** One session as the thread shows it, or null when it is not this account's. */
export async function polarCodeThread(
    user: SessionUser,
    sessionId: string,
    /** Pages of messages back, newest first. */
    pages = 1
): Promise<PolarCodeThread | null> {
    const access = await accessOf(user);
    if (access === "none") return null;
    const [detail, t, { context, model }, { todos, goal }, subagents] = await Promise.all([
        sessionDetailAction(sessionId, true, pages),
        getTranslations("agents"),
        contextOf(sessionId),
        todosOf(sessionId),
        subagentsOf(sessionId)
    ]);
    if (!detail) return null;
    // Only for whoever the answer route takes it from: the person who started
    // the session, while it runs. Somebody it was shared with reads, not steers.
    const asked =
        access === "manage" && !core.isSessionOver(detail.session.state)
            ? await pendingPermission(sessionId)
            : null;
    const permission = asked && (await getSession(sessionId, user.id)) ? asked : null;
    // A child's request that cannot be read leaves this session's thread readable.
    const childAsks =
        access === "manage"
            ? await childAsksOf(user.id, sessionId).catch((error: unknown) => {
                  console.warn("polaris: the child sessions' requests could not be read:", error);
                  return [];
              })
            : [];
    const messages: PolarCodeEntry[] = codeMessages
        .shownMessages(detail.messages)
        .map((message) => ({
            id: message.id,
            at: message.at,
            type: "message",
            role: message.role,
            // Polaris's own lines (an account switch, a resend) in the reader's words.
            text: message.role === "system" ? agentText(t, message.body) : message.body,
            detail: ""
        }));
    // Every tool call as a step of its own, with what it ran and answered. A
    // session whose calls were stored needs no "ran a tool" line as well.
    const tools: PolarCodeEntry[] = steps
        .codeToolSteps(detail.tools ?? [], !core.isSessionOver(detail.session.state))
        .map(({ id, at, step }) => ({
            id,
            at,
            type: "tool",
            role: step.kind,
            text: step.name,
            detail: step.input,
            step
        }));
    // What it wrote of its reasoning, folded where it came between the steps.
    const thoughts: PolarCodeEntry[] = (detail.tools ?? [])
        .filter((row) => row.kind === "thinking")
        .map((row) => ({
            id: row.id,
            at: row.at,
            type: "thinking",
            role: "agent",
            text: row.body,
            detail: ""
        }));
    const shownEvents =
        tools.length > 0
            ? detail.events.filter((event) => !steps.STEP_EVENT_KINDS.has(event.kind))
            : detail.events;
    const events: PolarCodeEntry[] = threadEvents(
        withoutEchoes(
            shownEvents,
            messages.filter((entry) => entry.role === "user").map((entry) => entry.text)
        )
    ).map((event, index) => {
        const key = SESSION_EVENT_KEYS[event.kind];
        return {
            id: `event:${event.kind}:${event.at}:${index}`,
            at: event.at,
            type: "event",
            role: event.kind,
            text: key ? t(key) : event.kind,
            detail:
                event.kind === "session.end"
                    ? endReason(t, event.detail)
                    : event.kind === "prompt" && event.subject
                      ? // The account the turn ran on.
                        t("session.events.onAccount", {
                            detail: event.detail,
                            account: event.subject
                        })
                      : event.detail
                        ? agentText(t, event.detail)
                        : event.subject
        };
    });
    // Stable on equal times, so a prompt and the event it caused keep the order
    // they were written in.
    const entries = [...messages, ...events, ...tools, ...thoughts].sort((a, b) => a.at.localeCompare(b.at));
    return {
        session: rowOf(t, detail.session, detail.events),
        entries,
        error: detail.session.error ? agentText(t, detail.session.error) : null,
        view: detail.session,
        canManage: access === "manage",
        starter: detail.session.ownerId === user.id,
        permission,
        childAsks,
        hasEarlier: detail.messages.length >= THREAD_PAGE * pages && pages < THREAD_PAGES_MAX,
        context,
        model,
        waiting:
            access === "manage" && !core.isSessionOver(detail.session.state)
                ? await promptQueue.listQueuedPrompts(sessionId).catch(() => [])
                : [],
        steers: acpProviders.steersMidTurn(detail.session),
        stopped: (() => {
            const last = messages.filter((entry) => entry.role !== "system").at(-1);
            return last && last.role !== "user" ? turnStop(last.text) : null;
        })(),
        refusedSignIn:
            access === "manage" && lastTurnRefused(detail.events)
                ? { account: await refusedAccountName(detail.session.accountId) }
                : null,
        signInNeeded:
            access === "manage" &&
            !core.isSessionOver(detail.session.state) &&
            awaitingSignIn(detail.events)
                ? (core.agentCliById(detail.session.cli)?.label ?? detail.session.cli)
                : null,
        queued:
            access === "manage" && core.isSessionQueued(detail.session.state)
                ? await queuedReason(t, user.id, sessionId)
                : null,
        todos,
        subagents,
        goal,
        lastEdit: lastChangeAt(detail.events),
        lastTool: lastToolAt(detail.events)
    };
}

export type PolarCodeChoices = Awaited<ReturnType<typeof sessionChoicesAction>> & {
    /** GitHub's page for installing Polaris's App on more repositories, or null
     *  where no App is set up (a token connection, or none). */
    readonly installUrl: string | null;
    /** Whether this person has linked a GitHub account at all: without one the
     *  menu offers to link it rather than a list that cannot fill. */
    readonly githubConnected: boolean;
    /** The person's Polar skills a task can start with, by name. */
    readonly skills: readonly { name: string; description: string }[];
    /** The person's sources and their models, and their own agents as
     *  personas (`composer-agents.ts`). Never a tool's name. */
    readonly code: CodeComposer;
};

/** What the composer offers - repositories and agents - or null for somebody
 *  who cannot start a session. */
export async function polarCodeChoices(user: SessionUser): Promise<PolarCodeChoices | null> {
    if ((await accessOf(user)) !== "manage") return null;
    const org = await polarShelfOrg(user);
    const [choices, installUrl, skills, repos, githubConnected] = await Promise.all([
        sessionChoicesAction(),
        // Unknown is no button rather than no choices.
        githubAppInstallUrl().catch(() => null),
        listSkills(user.id, org).catch(() => []),
        // Every repository the person's GitHub account reaches, not only the
        // ones set up for agents (`reachable-repos.ts`).
        reachable.reachableRepoPage(user.id, repoOptions.repoOptionsInput.parse({})),
        githubCredentialsForUser(user.id).then(
            (accounts) => accounts.length > 0,
            () => false
        )
    ]);
    const code = await codeComposerFor(user.id, choices.agents, org).catch(
        (error: unknown): CodeComposer => {
            console.error("polar: could not list the composer's sources", error);
            return {
                sources: [],
                personas: [],
                polarPolicy: { models: [], modelPolicy: "preferred" },
                problems: [{ source: "provider-keys", reason: "failed" }]
            };
        }
    );
    return {
        ...choices,
        repos: repos.items,
        reposNext: repos.next,
        installUrl,
        githubConnected,
        skills: skills.map(({ name, description }) => ({ name, description })),
        code
    };
}

/** A place the composer's picker offers besides Polaris: a paired computer
 *  (through its runner) or one of the person's own servers. */
export interface PolarCodeComputer {
    readonly id: string;
    readonly name: string;
    readonly online: boolean;
    /** Absent on an answer from before servers were listed: a computer. */
    readonly kind?: "computer" | "server";
    /** A computer whose desktop app starts Polaris's own agent; absent or
     *  false for an older app, where the engine is offered disabled. */
    readonly native?: boolean; /** A computer its owner turned off; absent on an older answer. */
    readonly off?: boolean;
}

/** How many of the person's servers the picker lists. */
const PICKER_SERVERS = 50;

/** The person's own computers a session can be placed on. Empty for somebody
 *  who could not start a session anyway. */
export async function polarCodeComputers(user: SessionUser): Promise<PolarCodeComputer[]> {
    if ((await accessOf(user)) !== "manage") return [];
    const [computers, servers] = await Promise.all([
        listComputers(user.id),
        prisma.host.findMany({
            where: { ownerId: user.id },
            select: { id: true, name: true, status: true, offlineSince: true },
            orderBy: [{ name: "asc" }, { id: "asc" }],
            take: PICKER_SERVERS
        })
    ]);
    return [
        ...computers.map(({ id, name, online, off, nativeAgent }) => ({
            id,
            name,
            online,
            off,
            kind: "computer" as const,
            native: nativeAgent
        })),
        ...servers.map((host) => ({
            id: host.id,
            name: host.name,
            online: host.status === "active" && host.offlineSince === null,
            kind: "server" as const
        }))
    ];
}

/** Where a continued session runs, when the person moved it. */
const continueSchema = z.object({
    sessionId: z.string(),
    target: z
        .object({
            kind: z.enum(["polaris", "computer", "server"]),
            id: z.string().uuid().nullable()
        })
        .refine((target) => (target.kind === "polaris") === (target.id === null))
        .optional()
});

/**
 * The prompt a task on one of the person's own agents starts with: its
 * instructions in front of what was typed, so a coding tool that has no
 * place for a system prompt still works the way the agent was set up to.
 * Null when there is no agent; an error when it is gone or runs on another
 * tool than the one asked for.
 */
async function promptWithAgent(
    user: SessionUser,
    input: unknown,
    prompt: string
): Promise<{ prompt: string; rules: PermissionRule[] } | { error: string } | null> {
    const body = input as { agentId?: unknown; cli?: unknown } | null;
    if (body?.agentId === undefined || body.agentId === null) return null;
    const agent =
        typeof body.agentId === "string"
            ? await agentFor(user.id, body.agentId, await polarShelfOrg(user))
            : null;
    // An agent is a persona over whatever model was picked: its instructions
    // lead the task on any engine.
    if (!agent) {
        return { error: (await getTranslations("polar"))("code.agentGone") };
    }
    return { prompt: agentTaskPrompt(agent, prompt), rules: agent.permission };
}

/** A page of the person's connected repositories for the composer's repository
 *  menu - searched, continued, or read back by id - or null for somebody who
 *  cannot start a session. */
export async function polarCodeRepos(
    user: SessionUser,
    request: repoOptions.RepoOptionsRequest
): Promise<{ items: repoOptions.RepoOption[]; next: string | null } | null> {
    if ((await accessOf(user)) !== "manage") return null;
    return reachable.reachableRepoPage(user.id, request);
}

const connectRepoInput = z.object({ fullName: core.repoFullNameSchema }).strict();

/**
 * A repository picked from the composer that has no agent row yet, set up so a
 * session can start on it (`connectSessionRepo`). The refusal says why in the
 * reader's words, with GitHub's step when the App is the reason.
 */
export async function polarCodeConnectRepo(
    user: SessionUser,
    raw: unknown
): Promise<{ id?: string; name?: string; error?: string; githubGap?: GithubInstallGap }> {
    const t = await getTranslations("agents");
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    const parsed = connectRepoInput.safeParse(raw);
    if (!parsed.success) return { error: t("text.pickRepository") };
    return connectPickedRepo(user.id, parsed.data.fullName);
}

/** A repository's branches for the composer's branch chip. */
export interface PolarCodeBranches {
    /** Null when GitHub would not say which one it is. */
    readonly defaultBranch: string | null;
    /** The default branch first, then the rest by name. */
    readonly branches: readonly string[];
}

/**
 * The branches of one of the person's connected repositories, read with the
 * GitHub App's installation (or the connected token when there is no App).
 * Null for a repository that is not theirs or not enabled, or when GitHub
 * would not list them.
 */
export async function polarCodeBranches(
    user: SessionUser,
    repoId: string
): Promise<PolarCodeBranches | null> {
    if ((await accessOf(user)) !== "manage") return null;
    const reach = await repoReach(user.id, repoId);
    if (!reach) return null;
    const { owner, name, token } = reach;
    const [defaultBranch, listed] = await Promise.all([
        repoDefaultBranch(owner, name, token),
        listRepoBranches(owner, name, token)
    ]);
    if (listed === null) return null;
    return { defaultBranch, branches: orderBranches(listed, defaultBranch) };
}

/**
 * The agent files of one of the person's connected repositories, on its
 * default branch (`repo-agents.ts`). Null where the repository is not theirs.
 */
export async function polarCodeRepoAgentFiles(
    user: SessionUser,
    repoId: string
): Promise<RepoAgentFile[] | null> {
    if ((await accessOf(user)) !== "manage") return null;
    const reach = await repoReach(user.id, repoId);
    return reach ? repoAgentFiles(reach, null) : null;
}

/**
 * One of the person's enabled repositories and how to read it on GitHub: the
 * App's installation, or the connected token where there is no App. Null for
 * a repository that is not theirs or not enabled.
 */
async function repoReach(
    userId: string,
    repoId: string
): Promise<{ owner: string; name: string; fullName: string; token: string | null } | null> {
    const repo = await prisma.agentRepo.findFirst({
        where: { id: repoId, ownerId: userId, enabled: true },
        select: { repoFullName: true }
    });
    if (!repo) return null;
    const [owner, name] = repo.repoFullName.split("/");
    if (!owner || !name) return null;
    const token =
        (await githubAppInstallationToken(owner).catch(() => null)) ??
        (await githubApiToken(owner).catch(() => null));
    return { owner, name, fullName: repo.repoFullName, token };
}

/**
 * The open issues of one of the person's repositories for the composer's issue
 * chip - the recent ones, or those GitHub finds for `query`. Null where the
 * repository is not theirs or GitHub would not list them.
 */
export async function polarCodeIssues(
    user: SessionUser,
    repoId: string,
    query: string
): Promise<{ items: readonly RepoIssue[] } | null> {
    if ((await accessOf(user)) !== "manage") return null;
    const reach = await repoReach(user.id, repoId);
    if (!reach) return null;
    const items = await listOpenIssues(reach.owner, reach.name, reach.token, query);
    return items ? { items } : null;
}

/** One issue or pull request of a repository the person connected, by number. */
export async function polarCodeRef(
    user: SessionUser,
    repoFullName: string,
    number: number
): Promise<Awaited<ReturnType<typeof readIssueRef>>> {
    if ((await accessOf(user)) !== "manage") return null;
    const repo = await prisma.agentRepo.findFirst({
        where: { repoFullName, ownerId: user.id, enabled: true },
        select: { id: true }
    });
    const reach = repo ? await repoReach(user.id, repo.id) : null;
    return reach ? readIssueRef(reach.owner, reach.name, number, reach.token) : null;
}

/**
 * The first prompt with the issue and skill the composer named folded in, read
 * here rather than taken from the browser. A string for the prompt, or the
 * sentence that says why it could not be built.
 */
async function promptWithStarters(
    user: SessionUser,
    input: unknown
): Promise<{ prompt: string } | { error: string } | null> {
    const parsed = codeStartersSchema.safeParse(input ?? {});
    if (!parsed.success) return { error: (await getTranslations("polar"))("code.starterGone") };
    const { issueNumber, skill } = parsed.data;
    if (issueNumber === null && skill === null) return null;
    const body = input as { prompt?: unknown; repoId?: unknown };
    const typed = typeof body.prompt === "string" ? body.prompt : "";
    let repo = "";
    let issue = null;
    if (issueNumber !== null) {
        const reach =
            typeof body.repoId === "string" ? await repoReach(user.id, body.repoId) : null;
        const read = reach
            ? await readIssue(reach.owner, reach.name, issueNumber, reach.token)
            : null;
        if (!reach || !read) return { error: (await getTranslations("polar"))("code.issueGone") };
        repo = reach.fullName;
        issue = read;
    }
    let picked: StarterSkill | null = null;
    if (skill !== null) {
        picked = (await agentSkills(user.id, [skill]))[0] ?? null;
        if (!picked) return { error: (await getTranslations("polar"))("code.skillGone") };
    }
    return { prompt: starterPrompt(typed, repo, issue, picked) };
}

/** The default branch first, then the rest by name, each once. */
export function orderBranches(names: readonly string[], defaultBranch: string | null): string[] {
    const rest = [...new Set(names)]
        .filter((name) => name !== defaultBranch)
        .sort((a, b) => a.localeCompare(b));
    return defaultBranch ? [defaultBranch, ...rest] : rest;
}

/** Start a session: the Agents app's own start, with its own validation. On a
 *  saved machine of the person's when one was picked. */
export async function polarCodeStart(
    user: SessionUser,
    raw: unknown
): Promise<{ id?: string; error?: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    const { savedMachineId, ...body } = (raw ?? {}) as { savedMachineId?: unknown } & Record<string, unknown>;
    if (savedMachineId === undefined || savedMachineId === null) return startCodeSession(user, body);
    const picked = z.string().uuid().safeParse(savedMachineId);
    if (!picked.success || !(await ownsSavedMachine(user.id, picked.data)))
        return { error: (await getTranslations("polar"))("machine.errors.noSaved") };
    return startingFrom(picked.data, () => startCodeSession(user, body));
}

async function startCodeSession(
    user: SessionUser,
    raw: unknown
): Promise<{ id?: string; error?: string }> {
    const pointed = await withCodeMentions(user, raw, "prompt");
    if ("error" in pointed) return { error: pointed.error };
    raw = pointed.body;
    const started = await promptWithStarters(user, raw);
    if (started && "error" in started) return { error: started.error };
    const typed = started
        ? started.prompt
        : typeof (raw as { prompt?: unknown } | null)?.prompt === "string"
          ? (raw as { prompt: string }).prompt
          : "";
    const asAgent = await promptWithAgent(user, raw, typed);
    if (asAgent && "error" in asAgent) return { error: asAgent.error };
    const prompt = asAgent?.prompt ?? started?.prompt;
    const {
        agentId: _agentId,
        goal: rawGoal,
        finish: rawFinish,
        surface: rawSurface,
        ...body
    } = (raw ?? {}) as {
        agentId?: unknown;
        goal?: unknown;
        finish?: unknown;
        surface?: unknown;
    } & Record<string, unknown>;
    const surface = startSurfaceSchema.safeParse(rawSurface ?? "terminal");
    if (!surface.success)
        return { error: (await getTranslations("agents"))("sessions.errors.checkForm") };
    // `/goal` typed at the start: kept on the session from its creation, so its
    // first turn is judged (`lib/agents/session-goal.ts`).
    const goal = startGoalSchema.safeParse(rawGoal ?? null);
    if (!goal.success)
        return {
            error: (await getTranslations("polar"))("goal.tooLong", { max: GOAL_CONDITION_MAX })
        };
    // What happens with the work when nobody is there; only a repository has
    // somewhere to put it.
    const finish = finishModeSchema.nullable().safeParse(rawFinish ?? null);
    if (!finish.success || (finish.data && typeof body.repoId !== "string"))
        return { error: (await getTranslations("polar"))("code.finish.needsRepo") };
    const toward = { condition: goal.data, finish: finish.data, task: typed };
    // A repository listed from GitHub with no agent row yet gets one now - the
    // composer does this on picking it, a start by name (`polarCodeStartLike`)
    // does it here.
    const fromGithub = typeof body.repoId === "string" ? githubRepoOf(body.repoId) : null;
    if (fromGithub) {
        const connected = await polarCodeConnectRepo(user, { fullName: fromGithub });
        if (!connected.id) return { error: connected.error };
        body.repoId = connected.id;
    }
    const resolved = await resolvedStart(user, body);
    if ("error" in resolved) return { error: resolved.error };
    const rest = resolved.input;
    const input = prompt !== undefined ? { ...rest, prompt } : rest;
    // A model picked here is Polar's list, so Polar's rule on whose keys this
    // person may spend holds: the deployment's only where the policy says so.
    const choice = core.sessionModelChoiceSchema
        .nullable()
        .safeParse((input as { modelChoice?: unknown } | null)?.modelChoice ?? null);
    // A tool that only takes the model's name (Claude Code, Codex, Gemini)
    // signs in with its own account, so there is no key to resolve for it.
    const cli = (input as { cli?: unknown } | null)?.cli;
    const keyed = typeof cli === "string" && core.MODEL_CHOICE_AGENT_CLIS.includes(cli);
    // A model group holds no key: the call resolves it member by member.
    if (keyed && choice.success && choice.data && choice.data.provider !== MODEL_GROUP_PROVIDER) {
        const credential = await polarCredentialFor(
            user.id,
            choice.data.provider,
            choice.data.payer
        );
        if (!credential)
            return { error: (await getTranslations("agents"))("sessions.errors.noModelKey") };
        // Pinned to the key Polar resolved, so the session spends that one.
        return withSurface(
            await withGoal(
                await startSessionAction(
                    {
                        ...(input as object),
                        modelChoice: { ...choice.data, payer: credential.source }
                    },
                    asAgent?.rules ?? []
                ),
                toward
            ),
            surface.data
        );
    }
    return withSurface(
        await withGoal(await startSessionAction(input, asAgent?.rules ?? []), toward),
        surface.data
    );
}

const startSurfaceSchema = z.enum(acpProviders.SESSION_SURFACES);

/**
 * Where a session started from Polar Code holds its conversation. Pure.
 *
 * Chat where it was picked and the agent can be driven there. A Terminal pick
 * for an agent whose terminal and Chat share one conversation (Claude, Codex,
 * `acp/handoff.ts`) is Chat too: every later message from Code already hands
 * such a session to Chat (`remoteTurn` in `session-runtime.ts`), and only the
 * first prompt stayed behind. That one went to the terminal's runner, which
 * runs `claude -p` as a fresh process for the turn and prints the answer only
 * when it exits, so Code waited for the process to boot and then drew the
 * reply in one piece. The terminal still takes the conversation back on a key.
 */
export function startSurfaceFor(
    cli: string,
    place: core.AgentSessionPlace,
    picked: acpProviders.SessionSurface
): acpProviders.SessionSurface {
    if (picked === "chat") return acpProviders.chatAvailable(cli, place) ? "chat" : "terminal";
    return acpHandoff.handsOff(cli, place) || acpProviders.startsInChat(cli, place) ? "chat" : "terminal";
}

/**
 * Holds the session just created in Chat when that is where Code answers it
 * (`startSurfaceFor`). Before its first prompt, which waits for the machine:
 * that prompt then opens the Chat connection rather than the terminal's turn.
 */
async function withSurface<T extends { id?: string }>(
    started: T,
    surface: acpProviders.SessionSurface
): Promise<T> {
    if (!started.id) return started;
    const row = await prisma.agentSession.findUnique({
        where: { id: started.id },
        select: { cli: true, place: true }
    });
    const place = core.AGENT_SESSION_PLACES.find((known) => known === row?.place);
    if (!row || !place || startSurfaceFor(row.cli, place, surface) !== "chat") return started;
    await prisma.agentSession.update({
        where: { id: started.id },
        data: { surface: "chat" },
        select: { id: true }
    });
    return started;
}

const startGoalSchema = z.string().trim().min(1).max(GOAL_CONDITION_MAX).nullable();

/** Puts the start's `/goal`, or the one a task left to finish on its own works
 *  toward, on the session just created. Its first prompt is delivered once the
 *  machine is up, well after this, so that turn is judged. */
async function withGoal<T extends { id?: string }>(
    started: T,
    toward: { condition: string | null; finish: FinishMode | null; task: string }
): Promise<T> {
    if (!started.id) return started;
    if (toward.finish) await startFinish(started.id, toward.finish, toward.task, toward.condition);
    else if (toward.condition) await setSessionGoal(started.id, toward.condition);
    return started;
}

// A pick that does not read costs only the head start, never the spare.
const warmSchema = z.object({ task: spareTaskSchema.nullable().catch(null) }).catch({ task: null });

/**
 * Have this person's session machine waiting while they type, with the picked
 * repository and agent already in it. Called when Code opens, when the pick
 * changes and again while it stays open; answers whether a spare is ready or on
 * its way. Nothing for somebody who could not start a session anyway.
 */
export async function polarCodeWarm(user: SessionUser, raw?: unknown): Promise<{ warm: boolean }> {
    if ((await accessOf(user)) !== "manage") return { warm: false };
    const { task } = warmSchema.parse(raw);
    const warm = await keepSpare(user.id);
    if (warm && task) afterResponse(() => prepareSpare(user.id, task));
    return { warm };
}

/** Say the next thing to a running session, through the Agents app's own reply. */
const onceSchema = z.object({
    /** The message's own id: sent again with it, nothing is sent twice. */
    clientKey: z.string().uuid().optional(),
    /** It waited on the device for the network. */
    later: z.boolean().optional()
});

export async function polarCodePrompt(
    user: SessionUser,
    input: unknown
): Promise<{
    error?: string;
    queued?: boolean;
    steered?: boolean;
    denied?: boolean;
    held?: boolean;
}> {
    const t = await getTranslations("polar");
    if ((await accessOf(user)) !== "manage") return { error: t("code.noAccess") };
    const once = onceSchema.safeParse(input);
    if (!once.success) return { error: t("code.offline.unreadable") };
    const { clientKey, later } = once.data;
    const { clientKey: _key, later: _later, job, ...body } = input as Record<string, unknown>;
    const noted = z.enum(NOTED_JOBS).safeParse(job);
    if (noted.success && typeof body.text === "string")
        body.text = withNote(body.text, (await jobNotesOf(user.id))[noted.data]);
    const send = async () => {
        const pointed = await withCodeMentions(user, body, "text");
        if ("error" in pointed) return { error: pointed.error };
        return promptSessionAction(pointed.body);
    };
    if (!clientKey) return send();
    // A message answers a question the agent has open by refusing it. One that
    // waited must not refuse a question its writer never saw: it waits longer.
    if (later) {
        const id = z.string().uuid().safeParse(body.sessionId);
        if (id.success && (await getSession(id.data, user.id)) && (await pendingPermission(id.data)))
            return { held: true };
    }
    const outcome = await sendOnce(user.id, clientKey, send);
    if ("sent" in outcome) return outcome.sent;
    if (outcome.claimed === "sent") return {};
    return outcome.claimed === "busy" ? { held: true } : { error: t("code.offline.unsure") };
}

const polarCodeGoalSchema = z.discriminatedUnion("action", [
    z
        .object({
            action: z.literal("set"),
            sessionId: z.string().trim().uuid(),
            condition: z.string().trim().min(1).max(GOAL_CONDITION_MAX)
        })
        .strict(),
    z.object({ action: z.literal("clear"), sessionId: z.string().trim().uuid() }).strict(),
    z.object({ action: z.literal("pause"), sessionId: z.string().trim().uuid() }).strict(),
    z.object({ action: z.literal("resume"), sessionId: z.string().trim().uuid() }).strict(),
    z
        .object({
            action: z.literal("edit"),
            sessionId: z.string().trim().uuid(),
            condition: z.string().trim().min(1).max(GOAL_CONDITION_MAX)
        })
        .strict(),
    /** What happens with the work when it is done; null hands it back. */
    z
        .object({
            action: z.literal("finish"),
            sessionId: z.string().trim().uuid(),
            finish: finishModeSchema.nullable()
        })
        .strict()
]);

/**
 * Set or clear a running session's `/goal` (`lib/agents/session-goal.ts`).
 * Setting one sends its condition as the next prompt, as Claude Code's /goal
 * starts a turn with it; a prompt that is refused takes the goal back off.
 */
export async function polarCodeGoal(
    user: SessionUser,
    input: unknown
): Promise<{ error?: string }> {
    const t = await getTranslations("polar");
    if ((await accessOf(user)) !== "manage") return { error: t("code.noAccess") };
    const parsed = polarCodeGoalSchema.safeParse(input);
    if (!parsed.success) return { error: t("goal.tooLong", { max: GOAL_CONDITION_MAX }) };
    const session = await getSession(parsed.data.sessionId, user.id);
    if (!session) return { error: t("code.goalFailed") };
    if (parsed.data.action === "clear") {
        await clearSessionGoal(session.id);
        return {};
    }
    if (core.isSessionOver(session.state) || core.isSessionQueued(session.state))
        return { error: t("code.goalFailed") };
    if (parsed.data.action === "pause" || parsed.data.action === "edit") {
        const changed = await changeSessionGoal(session.id, parsed.data);
        return changed ? {} : { error: t("code.goalFailed") };
    }
    if (parsed.data.action === "resume") {
        const next = await changeSessionGoal(session.id, parsed.data);
        if (!next) return { error: t("code.goalFailed") };
        // It goes on from here: the turn it was held before is sent now.
        return promptSessionAction({
            sessionId: session.id,
            text: continuationText(next),
            attachments: []
        });
    }
    if (parsed.data.action === "finish") {
        if (parsed.data.finish && !session.repoFullName)
            return { error: t("code.finish.needsRepo") };
        await changeFinish(session.id, parsed.data.finish);
        // An idle session goes on from here; judging it takes a model, so the
        // press is answered first.
        afterResponse(() => nudgeFinish(session.id));
        return {};
    }
    const goal = await setSessionGoal(session.id, parsed.data.condition);
    const sent = await promptSessionAction({
        sessionId: session.id,
        text: goal.condition,
        attachments: []
    });
    if (sent.error) await clearSessionGoal(session.id).catch(() => undefined);
    return sent;
}

/** Stop the turn a running session is on ("/stop"), as Escape does in its
 *  terminal; the session stays up for the next message. */
export async function polarCodeInterrupt(
    user: SessionUser,
    input: unknown
): Promise<{ error?: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    const parsed = polarCodeInterruptSchema.safeParse(input);
    // An id that is not one reads as a session that is not there.
    return interruptSessionAction(parsed.success ? parsed.data.sessionId : "");
}

/**
 * A finished subagent's own conversation, for whoever may read the session.
 * Asked by session and agent id: the transcript's path is looked up here and
 * never travels to the browser.
 */
export async function polarCodeSubagentTranscript(
    user: SessionUser,
    input: unknown
): Promise<SubagentTranscriptAnswer | null> {
    if ((await accessOf(user)) === "none") return null;
    const parsed = polarCodeSubagentSchema.safeParse(input);
    if (!parsed.success) return null;
    const { sessionId, agentId } = parsed.data;
    if (!(await getSession(sessionId, user.id))) return null;
    const read = await readSubagentTranscript(
        sessionId,
        await subagentTranscriptRef(sessionId, agentId)
    );
    if (read.kind !== "rows") return read;
    return { ...read, rows: read.rows.map((row) => ({ ...row, body: scrubOutput(row.body) })) };
}

/** Change a running Claude session's model from its thread. */
export async function polarCodeModel(
    user: SessionUser,
    input: unknown
): Promise<{ error?: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    return setSessionModelAction(input);
}

/** The models a running session can switch to, as its thread's picker offers
 *  them: those of the source it already signs in with, for a tool that changes
 *  model mid-session (Claude Code). `id` is what `polarCodeModel` takes;
 *  "default" is the account's own. Null when the session is not this person's
 *  to read. */
export async function polarCodeModels(
    user: SessionUser,
    sessionId: string
): Promise<{
    title: string;
    current: string;
    switchable: boolean;
    models: Array<{ id: string; name: string; provider: string }>;
} | null> {
    const thread = await polarCodeThread(user, sessionId);
    if (!thread) return null;
    const view = thread.view;
    const current = view.modelChoice?.model ?? "default";
    const switchable =
        thread.canManage && thread.session.live && core.takesPermissionMode(view.cli);
    if (!switchable) return { title: thread.session.title, current, switchable, models: [] };
    const choices = await polarCodeChoices(user);
    const source = choices ? liveSourceFor(choices.code.sources, view) : null;
    return {
        title: thread.session.title,
        current,
        switchable,
        models: (source?.models ?? []).map((model) => ({
            id: model.model ?? "default",
            name: model.name,
            provider: model.provider
        }))
    };
}

/** A repository named aloud, matched to one the person can start in: the full
 *  name, or the repository's own name without its owner. */
export function repositoryNamed<T extends { name: string }>(
    repos: readonly T[],
    spoken: string
): T | null {
    const wanted = spoken.trim().toLowerCase();
    if (!wanted) return null;
    return (
        repos.find((repo) => repo.name.toLowerCase() === wanted) ??
        repos.find((repo) => repo.name.toLowerCase().split("/").at(-1) === wanted) ??
        null
    );
}

/**
 * A new session like `from` - the same tool, account, model and place - in
 * the same repository or the one named, with no first message: what is to be
 * done is sent to it next. Starts through `polarCodeStart`, so the same access
 * checks apply and the tool is resolved again from this person's own sources.
 */
export async function polarCodeStartLike(
    user: SessionUser,
    input: { from: string; title: string; repository: string | null }
): Promise<{ id?: string; error?: string }> {
    const thread = await polarCodeThread(user, input.from);
    if (!thread) return { error: "not_found" };
    const view = thread.view;
    let repoId = view.repoId;
    if (input.repository) {
        if ((await accessOf(user)) !== "manage")
            return { error: (await getTranslations("polar"))("code.noAccess") };
        // Searched rather than read off the first page, so any repository the
        // person reaches can be named.
        const page = await reachable.reachableRepoPage(
            user.id,
            repoOptions.repoOptionsInput.parse({ query: input.repository.trim().slice(0, 200) })
        );
        const repo = repositoryNamed(page.items, input.repository);
        if (!repo) return { error: "no_repository" };
        repoId = repo.id;
    }
    return polarCodeStart(user, {
        repoId,
        title: input.title,
        cli: view.cli,
        ...(view.command ? { command: view.command } : {}),
        accountId: view.accountId,
        useMachineLogin: view.useMachineLogin,
        modelChoice: view.modelChoice,
        place: view.place,
        hostId: view.hostId,
        runnerId: view.runnerId,
        prompt: ""
    });
}

/** Change how hard a running Claude session thinks, from its thread. */
export async function polarCodeEffort(
    user: SessionUser,
    input: unknown
): Promise<{ error?: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    return setSessionEffortAction(input);
}

/** Switch a running Claude session's fast mode, from its thread. */
export async function polarCodeFast(
    user: SessionUser,
    input: unknown
): Promise<{ error?: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    return setSessionFastAction(input);
}

/** The accounts a running session could move to, from its thread. */
export async function polarCodeAccounts(
    user: SessionUser,
    input: unknown
): Promise<Awaited<ReturnType<typeof sessionAccountsAction>> | { error: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    const parsed = polarCodeInterruptSchema.safeParse(input);
    return parsed.success ? sessionAccountsAction(parsed.data.sessionId) : null;
}

/** Move a running session to another account, from its thread. */
export async function polarCodeSwitchAccount(
    user: SessionUser,
    input: unknown
): Promise<{ error?: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    return switchSessionAccountAction(input);
}

/** Change a running session's permission mode from its thread. */
export async function polarCodeMode(
    user: SessionUser,
    input: unknown
): Promise<{ error?: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    return setSessionModeAction(input);
}

/** Hold a running session in its terminal or in Chat, from its thread. */
export async function polarCodeSurface(
    user: SessionUser,
    input: unknown
): Promise<{ error?: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    return setSessionSurfaceAction(input);
}

/** Take a session that has not started out of the queue, from its thread. One
 *  that started meanwhile is stopped the ordinary way. */
export async function polarCodeCancel(
    user: SessionUser,
    input: unknown
): Promise<{ error?: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    const parsed = polarCodeInterruptSchema.safeParse(input);
    return stopSessionAction(parsed.success ? parsed.data.sessionId : "");
}

/**
 * Carry on with a session that has ended, in a new one on the same work: its
 * branch, agent, account and machine, and the conversation so far where the
 * agent can take it. The Agents app's own fork, with every check a start makes.
 * A `target` moves it: to Polaris, one of the person's computers or servers.
 */
export async function polarCodeContinue(
    user: SessionUser,
    input: unknown
): Promise<{ id?: string; error?: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    const parsed = continueSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("polar"))("code.continueFailed") };
    const { sessionId, target } = parsed.data;
    // Where it ran: the same session again, its conversation reopened.
    if (!target) {
        const session = await getSession(sessionId, user.id);
        if (!session) return { error: (await getTranslations("agents"))("sessions.errors.gone") };
        if (!core.isSessionOver(session.state)) return { id: session.id };
        const reopened = await reopenSessionAs(session, user.id, null);
        return reopened.error ? { error: reopened.error } : { id: session.id };
    }
    const answer = await forkSessionAction(sessionId, placeOf(target), { carry: "restore" });
    return answer.id ? { id: answer.id } : { error: answer.error };
}

const polarCodeSwitchSchema = z
    .object({ sessionId: z.string().uuid(), pick: codePickSchema })
    .strict();

/**
 * Hand a running session to another agent or model, from its thread. The pick
 * is resolved from this person's own sources, the way a start resolves it, so
 * only an agent they can use is ever started; the Agents action then replaces
 * the agent where the session runs or, where that is not possible, saves the
 * work, stops the session and starts a new one with the conversation.
 */
export async function polarCodeSwitch(
    user: SessionUser,
    input: unknown
): Promise<{ id?: string; error?: string }> {
    if ((await accessOf(user)) !== "manage")
        return { error: (await getTranslations("polar"))("code.noAccess") };
    const parsed = polarCodeSwitchSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("agents"))("session.switch.errors.invalid") };
    const resolved = await resolvedStart(user, { pick: parsed.data.pick });
    if ("error" in resolved) return { error: resolved.error };
    const answer = await switchSessionAgentAction({
        sessionId: parsed.data.sessionId,
        ...resolved.input
    });
    return answer.id ? { id: answer.id } : { error: answer.error };
}

/** How long taking a live session out waits on its stop before answering;
 *  the machine's teardown carries on after the answer. */
const STOP_ANSWER_MS = 3_000;

/**
 * Take a session out of the person's Code history, or rename it. Taking a
 * finished one out needs only to be able to read it - it is their own list;
 * one still live (idle at its prompt counts) is stopped first, which needs the
 * right to manage, and only for a session they started. Renaming changes the
 * session for Agents too, so it needs the right to manage. False when nothing
 * changed.
 */
export async function polarCodeEdit(
    user: SessionUser,
    body: unknown
): Promise<{ ok: boolean; ids?: string[] }> {
    const parsed = polarCodeEditSchema.safeParse(body);
    if (!parsed.success) return { ok: false };
    const access = await accessOf(user);
    const edit = parsed.data;
    if ("sessionIds" in edit) {
        if (access === "none") return { ok: false };
        if (edit.action === "archive") {
            const ids = await hideSessionsFromPolar(edit.sessionIds, user.id);
            return { ok: ids.length > 0, ids };
        }
        return {
            ok: (await pinSessionsInPolar(edit.sessionIds, user.id, edit.action === "pin")) > 0
        };
    }
    if (edit.action === "delete") {
        if (access === "none") return { ok: false };
        const row = await prisma.agentSession.findFirst({
            where: { id: edit.sessionId, startedById: user.id },
            select: { state: true }
        });
        if (!row) return { ok: false };
        if (!core.isSessionOver(row.state as core.AgentSessionState)) {
            if (access !== "manage") return { ok: false };
            const hide = () => hideSessionFromPolar(edit.sessionId, user.id);
            const stopping = stopSessionAction(edit.sessionId).then(
                (stopped) => (stopped.error ? false : hide()),
                () => hide()
            );
            afterResponse(() => stopping);
            const settled = await Promise.race([
                stopping,
                new Promise<null>((resolve) => setTimeout(() => resolve(null), STOP_ANSWER_MS))
            ]);
            if (settled !== null) return { ok: settled };
        }
        return { ok: await hideSessionFromPolar(edit.sessionId, user.id) };
    }
    if (access !== "manage") return { ok: false };
    return { ok: await renameSession(edit.sessionId, user.id, edit.title) };
}

/** How long after "send now" stops a turn the message is sent anyway, when
 *  the agent's stop reported no turn end. */
const QUEUE_NOW_GRACE_MS = 4_000;

/**
 * Change a message waiting in a session's queue: edit it, take it back, move
 * it, or send it now (the turn stops and it goes next); or stop the turn and
 * wait, with every typed message handed back. A taken-back message answers
 * with its text, for the reply box; one already sent answers `gone`, so the
 * screen can say it went.
 */
export async function polarCodeQueue(
    user: SessionUser,
    body: unknown
): Promise<{ text?: string; gone?: boolean; error?: string }> {
    const t = await getTranslations("polar");
    if ((await accessOf(user)) !== "manage") return { error: t("code.noAccess") };
    const parsed = polarCodeQueueSchema.safeParse(body);
    if (!parsed.success) return { error: t("code.queue.invalid") };
    const edit = parsed.data;
    // Only the person who started the session steers it.
    const session = await getSession(edit.sessionId, user.id);
    if (!session) return { error: t("code.queue.invalid") };
    if (edit.action === "stop") {
        // Taken back before the turn stops, so its end has nothing typed to send.
        const back = await promptQueue.takeBackTypedPrompts(edit.sessionId);
        const stopped = await interruptSessionAction(edit.sessionId);
        if (stopped.error) return stopped;
        return back.length > 0 ? { text: back.join("\n\n") } : {};
    }
    if (edit.action === "move")
        return (await promptQueue.reorderQueuedPrompt(edit.sessionId, edit.id, edit.direction))
            ? {}
            : { gone: true };
    if (edit.action === "now") {
        const pending = (await pendingPermission(edit.sessionId)) !== null;
        const route = promptQueue.queueNowRoute(session.state, pending);
        if (route === "deny") {
            // Pressed while the agent waits on a permission prompt: the
            // request is denied with this message as its reason, as typing it
            // would (Claude Code / Codex), instead of typing into the prompt.
            const row = await promptQueue.takeQueuedPrompt(edit.sessionId, edit.id);
            if (!row) return { gone: true };
            const sent = await promptSessionAction({ sessionId: edit.sessionId, ...row });
            return sent.error ? { error: sent.error, text: row.text } : {};
        }
        if (route === "steer") {
            // Mid-turn: into the running turn where the agent takes one.
            if (await promptQueue.steerQueuedPrompt(session, edit.id)) return {};
        }
        if (!(await promptQueue.reorderQueuedPrompt(edit.sessionId, edit.id, "front"))) {
            const rows = await promptQueue.listQueuedPrompts(edit.sessionId);
            if (rows[0]?.id !== edit.id) return { gone: true };
        }
        if (route === "deliver") {
            return (await promptQueue.deliverNextQueued(edit.sessionId))
                ? {}
                : { error: t("code.queue.notTaken") };
        }
        // Mid-turn and not taken: the turn is stopped and its end sends the
        // front of the queue.
        const stopped = await interruptSessionAction(edit.sessionId);
        if (stopped.error) return stopped;
        // A stop that reports no turn end (an agent that just sits at its
        // prompt afterwards) still gets it: claiming a row twice cannot send it twice.
        afterResponse(async () => {
            await new Promise((resolve) => setTimeout(resolve, QUEUE_NOW_GRACE_MS));
            const now = await getSession(edit.sessionId, user.id).catch(() => null);
            if (now && core.isSessionListening(now.state))
                await promptQueue.deliverNextQueued(edit.sessionId);
        });
        return {};
    }
    if (edit.action === "edit")
        return (await promptQueue.editQueuedPrompt(edit.sessionId, edit.id, edit.text))
            ? {}
            : { gone: true };
    const text = await promptQueue.takeBackQueuedPrompt(edit.sessionId, edit.id);
    return text === null ? { gone: true } : { text };
}

/** A session's transcript as a file in one of the formats, or null when this
 *  reader cannot open the session. */
export async function polarCodeTranscript(
    user: SessionUser,
    sessionId: string,
    format: transcript.TranscriptFormat
): Promise<{ name: string; type: string; body: string } | null> {
    const thread = await polarCodeThread(user, sessionId);
    if (!thread) return null;
    const session: transcript.TranscriptSession = {
        id: thread.view.id,
        title: thread.view.title,
        repo: thread.session.repo,
        branch: thread.session.branch,
        cli: thread.view.cli,
        createdAt: thread.session.createdAt
    };
    const t = await getTranslations("polar");
    // A file travels: masked whoever downloads it.
    const entries = maskEntries(thread.entries);
    const body =
        format === "md"
            ? transcript.transcriptMarkdown(session, entries, {
                  you: t("code.transcript.you"),
                  agent: t("code.transcript.agent"),
                  polaris: t("code.transcript.polaris"),
                  repository: t("code.transcript.repository"),
                  branch: t("code.transcript.branch"),
                  started: t("code.transcript.started"),
                  steps: t("code.transcript.steps")
              })
            : transcript.transcriptJsonl(session, entries);
    return { ...transcript.transcriptFile(session, format), body };
}

const dropSchema = z.object({
    sessionId: z.string().uuid(),
    attachments: z.array(z.string().min(1).max(100)).min(1).max(10)
});

/** Puts files dropped on a session's terminal in its checkout and answers where. */
export async function polarCodeDrop(
    user: SessionUser,
    input: unknown
): Promise<{ paths?: string[]; error?: string }> {
    const t = await getTranslations("polar");
    if ((await accessOf(user)) !== "manage") return { error: t("code.noAccess") };
    const parsed = dropSchema.safeParse(input);
    if (!parsed.success) return { error: t("code.offline.unreadable") };
    const session = await getSession(parsed.data.sessionId, user.id);
    if (!session || session.place !== "local") return { error: t("bench.drop.failed") };
    const found = await sessionAttachmentsFor(user.id, parsed.data.attachments);
    if ("refusal" in found) return { error: t("bench.drop.failed") };
    // Named by the upload, so a second drop never writes over the first.
    const files = found.files.map((file) => ({
        ...file,
        path: `${ATTACHMENTS_DIR}/${file.id.slice(-8)}-${attachmentFileName(0, file.name)}`
    }));
    await placeAttachments(session, user.id, files);
    return { paths: files.map((file) => file.path) };
}
