/**
 * Agent sessions, as rows.
 *
 * The database half: creating one, listing them, recording what a machine
 * reported, and letting a session prove it is the one it says it is. What
 * actually starts, steers and stops a process lives in `session-runtime.ts` -
 * split because this half is exercisable without a machine and that half is not.
 *
 * Ownership is the repository's. A session belongs to the AgentRepo it works in,
 * and reaching that repository is what reaching the session means, so there is no
 * second answer to "may I" here that could drift from the first.
 */

import { storedExtraRepos, type ExtraRepo } from "./extra-repos";
import type { PermissionRule } from "@/lib/polar/agents/permissions";
import { prisma, Prisma } from "@polaris/db";
import { applyTaskTool, storedTodos } from "@/lib/agents/session-asks";
import { branchPrefixOf } from "@/lib/polar/branch-prefix";
import { applyBackground, mayEndTasks, NO_LIVE_STATE, storedLiveState } from "@/lib/agents/session-background";
import { touchSession } from "./session-live";
import { createdSessionBranch } from "./session-branch";
import { expirePermissions, settlesPermissions } from "./session-permissions";
import * as core from "@polaris/core";
import * as acpProviders from "./acp/providers";
import { generateToken, hashToken } from "@polaris/core/tokens";
import { readSessionCursor } from "./session-cursor";
import { NATIVE_ENGINE } from "@/lib/polar/native/engine-choice";
import {
    GENERAL_SCOPE,
    getPlatformAgentDefaults,
    scopeOf,
    withTierGate
} from "./agent-defaults-service";
import { clearSessionWaiting, noticeSessionEnded, noticeSessionWaiting } from "./agent-notices";
import * as subagents from "./session-subagents";

/**
 * A failure whose message is meant for whoever is reading the screen.
 *
 * The distinction this draws is the whole reason it exists. A session that will
 * not start fails somewhere down a stack of things a person has never heard of -
 * a daemon rejecting an environment value, a socket that refused, an SSH host key
 * - and the message from any of those is worse than useless on a screen: it names
 * internals, it suggests nothing to do, and where it quotes an address or a path
 * it hands out something nobody asked to publish.
 *
 * So only what is thrown as one of these is shown. Everything else is logged and
 * reported as a sentence that says what happened without pretending to explain
 * it. A message here has to pass the test every message in Polaris passes: it
 * says what is wrong in terms the reader can see, and where there is something to
 * press, it says what.
 */
/** A stored place, read back. Anything unknown is the box, as before. */
function readPlace(raw: string): core.AgentSessionPlace {
    return (core.AGENT_SESSION_PLACES as readonly string[]).includes(raw)
        ? (raw as core.AgentSessionPlace)
        : "local";
}

export class SessionRefusal extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SessionRefusal";
    }
}

/**
 * What to put on a session that would not start.
 *
 * The general sentence is deliberately not an apology and not a stack trace: it
 * says the session is the thing to look at, which is true, and the events on it
 * are what a person can actually read.
 */
export function readableFailure(error: unknown, context: string): string {
    if (error instanceof SessionRefusal) return error.message;
    console.error(`[agent-session] ${context}:`, error);
    return "Polaris could not start this session. Nothing was left running.";
}

/**
 * The same failure, as the thing that actually went wrong.
 *
 * Kept alongside the sentence rather than instead of it, and shown on the
 * session itself. The sentence is what a screen reads well; this is what makes
 * the difference between a person saying "it did not work" and a person saying
 * what did not work - and on a deployment where nobody opens a terminal or reads
 * a container's logs, a message with the reason removed leaves them with
 * nothing at all. The session belongs to whoever is reading it, so there is
 * nobody here to keep it from.
 *
 * Bounded, because a daemon that is unhappy can be unhappy at length.
 */
export function failureDetail(error: unknown): string | null {
    if (error instanceof SessionRefusal) return null;
    const said = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    const trimmed = said.trim();
    return trimmed ? trimmed.slice(0, 2000) : null;
}

export interface SessionView {
    readonly id: string;
    readonly title: string;
    /** Whose credentials this session runs on. Whoever started it: a session
     *  spends the account of the person who asked for it, never the
     *  repository's, and null on one started before this was recorded. */
    readonly ownerId: string | null;
    /** The repository it works in, or null for a workspace - an agent opened on
     *  a machine of its own with nothing checked out. */
    readonly repoId: string | null;
    /** Its `owner/name`, or empty for a workspace. Empty rather than null so
     *  every screen that prints it prints nothing rather than "null". */
    readonly repoFullName: string;
    readonly cli: string;
    readonly command: string | null;
    readonly place: core.AgentSessionPlace;
    /** Whether it runs on the machine everybody shares rather than on this
     *  account's own. Only meaningful where Polaris owns the machine. */
    readonly sharedHome: boolean;
    /** Whether the agent may run commands without asking, or null for a session
     *  that predates the question. Resolved by `agentRunsUnattended`. */
    readonly unattended: boolean | null;
    /** How the agent asks before it acts, or null for the place's own rule. */
    readonly permissionMode: core.SessionPermissionMode | null;
    /** Terminal (the agent's own interface) or Chat (over ACP). */
    readonly surface: acpProviders.SessionSurface;
    /** How hard the agent thinks, or null for the tool's own default. */
    readonly effort: core.AgentEffortLevel | null;
    /** Switched to the faster, dearer tier. */
    readonly fast: boolean;
    /** The account picked when the session was started, or null. */
    readonly accountId: string | null;
    /** Whether it was told to sign in with nothing and let the machine's own
     *  login answer. Distinct from a null `accountId`, which is "whichever of
     *  mine resolves". */
    readonly useMachineLogin: boolean;
    /** The provider and model a multi-provider tool works with, or null. */
    readonly modelChoice: core.SessionModelChoice | null;
    readonly hostId: string | null;
    readonly hostName: string | null;
    /** The paired computer, for a session placed on one. */
    readonly runnerId: string | null;
    readonly state: core.AgentSessionState;
    readonly detail: string;
    readonly branch: string;
    readonly baseRef: string;
    /** Repositories cloned beside its own checkout. */
    readonly extraRepos?: readonly ExtraRepo[];
    /** Set on a view of one of those: the folder its checkout steps run in. */
    readonly repoDir?: string;
    /** A folder the person chose on their own computer, for a session there; empty otherwise. */
    readonly localFolder: string;
    readonly taskId: string | null;
    readonly error: string | null;
    readonly lastEventAt: string | null;
    readonly startedAt: string | null;
    readonly finishedAt: string | null;
    readonly createdAt: string;
    /** What became of the work in its container when it ended, or null for a
     *  session still running or one that ended before this was recorded. */
    readonly work: SessionWork | null;
    /** The pull request opened from its branch, or null for none yet. Only the
     *  number and the link: whether it is open is GitHub's to say. */
    readonly pullRequest: { readonly number: number; readonly url: string } | null;
    /** The GitHub issue an automation opened it for, or null. */
    readonly issueNumber: number | null;
    /** The session it was forked from, or null. */
    readonly parentId: string | null;
    /** The session whose agent started this one, or null. */
    readonly spawnedById?: string | null;
    /** The starter's own tags (`session-tags.ts`). */
    readonly tags?: readonly string[];
    /** The latest turn ended in an error and nothing has run since. */
    readonly turnFailed?: boolean;
    /** The person stopped the latest turn. */
    readonly turnInterrupted?: boolean;
    /** A background command or monitor its agent started is still running. */
    readonly watching?: boolean;
    /** Taken out of the starter's Polar history (archived). */
    readonly archived?: boolean;
    /** Pinned by its starter in Polar. */
    readonly pinnedAt?: string | null;
    /** Stopped by Polaris to free a slot, not by a person. */
    readonly retired?: boolean;
    /** What its transcript says it spent. Zero for an agent whose transcript
     *  reports nothing; `costUsd` null while no counted turn had a priced model. */
    readonly usage: SessionUsage;
}

export interface SessionUsage {
    readonly tokensIn: number;
    readonly tokensOut: number;
    readonly costUsd: number | null;
}

/** The outcome of saving a session's work when it ended. */
export interface SessionWork {
    readonly state: SessionWorkState;
    readonly commits: number;
    readonly branch: string;
    /** Why it could not be pushed, for a `kept` one. */
    readonly reason: SessionWorkReason | null;
}

export const SESSION_WORK_STATES = ["pushed", "clean", "kept", "discarded"] as const;
export type SessionWorkState = (typeof SESSION_WORK_STATES)[number];

export const SESSION_WORK_REASONS = [
    "rejected",
    "policy",
    "auth",
    "computerAuth",
    "unreachable",
    "other"
] as const;
export type SessionWorkReason = (typeof SESSION_WORK_REASONS)[number];

/** A stored work outcome, read total: a value this build does not know is no
 *  outcome rather than a word nobody can act on. */
export function readWork(record: {
    workState: string | null;
    workCommits: number | null;
    workBranch: string | null;
    workError: string | null;
}): SessionWork | null {
    const state = (SESSION_WORK_STATES as readonly string[]).includes(record.workState ?? "")
        ? (record.workState as SessionWorkState)
        : null;
    if (!state) return null;
    const reason = (SESSION_WORK_REASONS as readonly string[]).includes(record.workError ?? "")
        ? (record.workError as SessionWorkReason)
        : state === "kept"
          ? "other"
          : null;
    return {
        state,
        commits: Math.max(0, record.workCommits ?? 0),
        branch: record.workBranch ?? "",
        reason
    };
}

const VIEW_SELECT = {
    id: true,
    title: true,
    startedById: true,
    repoId: true,
    cli: true,
    command: true,
    place: true,
    sharedHome: true,
    unattended: true,
    permissionMode: true,
    surface: true,
    effort: true,
    fast: true,
    accountId: true,
    useMachineLogin: true,
    modelProvider: true,
    model: true,
    modelPayer: true,
    hostId: true,
    runnerId: true,
    state: true,
    detail: true,
    branch: true,
    baseRef: true,
    extraRepos: true,
    localFolder: true,
    taskId: true,
    error: true,
    lastEventAt: true,
    startedAt: true,
    finishedAt: true,
    createdAt: true,
    workState: true,
    workCommits: true,
    workBranch: true,
    workError: true,
    prNumber: true,
    prUrl: true,
    issueNumber: true,
    parentId: true,
    spawnedById: true,
    tags: true,
    turnFailedAt: true,
    turnInterruptedAt: true,
    liveState: true,
    polarHiddenAt: true,
    polarPinnedAt: true,
    retiredAt: true,
    tokensIn: true,
    tokensOut: true,
    costUsd: true,
    repo: { select: { repoFullName: true } },
    host: { select: { name: true } }
} as const;

type SessionRecord = {
    [K in keyof typeof VIEW_SELECT]: unknown;
} & {
    id: string;
    title: string;
    startedById: string | null;
    repoId: string | null;
    cli: string;
    command: string | null;
    place: string;
    sharedHome: boolean;
    unattended: boolean | null;
    permissionMode: string | null;
    surface: string;
    effort: string | null;
    fast: boolean;
    accountId: string | null;
    useMachineLogin: boolean;
    modelProvider: string | null;
    model: string | null;
    modelPayer: string | null;
    hostId: string | null;
    runnerId: string | null;
    state: string;
    detail: string;
    branch: string;
    baseRef: string;
    localFolder: string;
    taskId: string | null;
    error: string | null;
    lastEventAt: Date | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    createdAt: Date;
    workState: string | null;
    workCommits: number | null;
    workBranch: string | null;
    workError: string | null;
    prNumber: number | null;
    prUrl: string | null;
    issueNumber: number | null;
    parentId: string | null;
    spawnedById?: string | null;
    tags?: string[];
    turnFailedAt?: Date | null;
    turnInterruptedAt?: Date | null;
    polarHiddenAt?: Date | null;
    polarPinnedAt?: Date | null;
    retiredAt?: Date | null;
    tokensIn: number;
    tokensOut: number;
    costUsd: number | null;
    repo: { repoFullName: string } | null;
    host: { name: string } | null;
};

/** A stored state column is not a type: a newer build could have written one this
 *  one has never heard of, and a screen that rendered it raw would show a word
 *  nobody can act on. */
function readState(value: string): core.AgentSessionState {
    return (core.AGENT_SESSION_STATES as readonly string[]).includes(value)
        ? (value as core.AgentSessionState)
        : "failed";
}

function toView(record: SessionRecord): SessionView {
    return {
        id: record.id,
        title: record.title,
        ownerId: record.startedById,
        repoId: record.repoId,
        repoFullName: record.repo?.repoFullName ?? "",
        cli: record.cli,
        command: record.command,
        place: readPlace(record.place),
        sharedHome: record.sharedHome,
        unattended: record.unattended,
        permissionMode: core.sessionPermissionMode(record.permissionMode),
        surface: acpProviders.readSurface(record.surface),
        effort: core.isAgentEffortLevel(record.effort) ? record.effort : null,
        fast: record.fast,
        accountId: record.accountId,
        useMachineLogin: record.useMachineLogin,
        modelChoice:
            record.modelProvider && record.model
                ? {
                      provider: record.modelProvider,
                      model: record.model,
                      payer:
                          record.modelPayer === "own" || record.modelPayer === "instance"
                              ? record.modelPayer
                              : null
                  }
                : null,
        hostId: record.hostId,
        hostName: record.host?.name ?? null,
        runnerId: record.runnerId,
        state: readState(record.state),
        detail: record.detail,
        branch: record.branch,
        baseRef: record.baseRef,
        extraRepos: storedExtraRepos(record.extraRepos),
        localFolder: record.localFolder,
        taskId: record.taskId,
        error: record.error,
        lastEventAt: record.lastEventAt?.toISOString() ?? null,
        startedAt: record.startedAt?.toISOString() ?? null,
        finishedAt: record.finishedAt?.toISOString() ?? null,
        createdAt: record.createdAt.toISOString(),
        work: readWork(record),
        pullRequest:
            record.prNumber !== null && record.prUrl
                ? { number: record.prNumber, url: record.prUrl }
                : null,
        issueNumber: record.issueNumber ?? null,
        parentId: record.parentId ?? null,
        spawnedById: record.spawnedById ?? null,
        tags: record.tags ?? [],
        turnFailed: Boolean(record.turnFailedAt),
        turnInterrupted: Boolean(record.turnInterruptedAt),
        watching: storedLiveState(record.liveState).tasks.some((task) => task.state === "running"),
        archived: Boolean(record.polarHiddenAt),
        pinnedAt: record.polarPinnedAt?.toISOString() ?? null,
        retired: Boolean(record.retiredAt),
        usage: {
            tokensIn: record.tokensIn ?? 0,
            tokensOut: record.tokensOut ?? 0,
            costUsd: record.costUsd ?? null
        }
    };
}

const SESSIONS_LISTED = 200;

/**
 * Every session this account reaches, newest first.
 *
 * Two ways to reach one, because there are two kinds. A session about a
 * repository belongs to whoever owns that repository, as it always did. A
 * workspace has no repository to resolve through, so it belongs to the person
 * who started it and to nobody else - which is also the only thing it was ever
 * about.
 */
export async function listSessions(
    ownerId: string,
    options: {
        repoId?: string;
        live?: boolean;
        limit?: number;
        /** Only the sessions this account started itself, not every session on
         *  a repository it owns. */
        mine?: boolean;
        /** `sessionCursor` of the last session of the previous page: the list
         *  goes on after it, even once that session is gone. */
        after?: string;
        /** Leave out what the person took out of Polar's Code history. */
        polar?: boolean;
        /** Only what a list always shows, however old: pinned, or still going. */
        kept?: boolean;
        /** Only the sessions of one workspace shelf: an organization's, or null
         *  for the personal one. Absent lists every shelf (the MCP tools). */
        orgId?: string | null;
    } = {}
): Promise<SessionView[]> {
    const after = options.after === undefined ? null : readSessionCursor(options.after);
    if (options.after !== undefined && !after) return [];
    const records = await prisma.agentSession.findMany({
        where: {
            OR: [{ repo: { ownerId } }, { repoId: null, startedById: ownerId }],
            ...(options.mine ? { startedById: ownerId } : {}),
            ...(options.orgId !== undefined ? { orgId: options.orgId } : {}),
            ...(options.polar ? { polarHiddenAt: null } : {}),
            ...(options.repoId ? { repoId: options.repoId } : {}),
            ...(options.live ? { state: { notIn: ["stopped", "failed"] } } : {}),
            ...(options.kept
                ? {
                      AND: [
                          {
                              OR: [
                                  { polarPinnedAt: { not: null } },
                                  { state: { notIn: FINISHED_STATES } }
                              ]
                          }
                      ]
                  }
                : {}),
            ...(after
                ? {
                      AND: [
                          {
                              OR: [
                                  { createdAt: { lt: after.at } },
                                  { createdAt: after.at, id: { lt: after.id } }
                              ]
                          }
                      ]
                  }
                : {})
        },
        // The id breaks a tie on the time, so a page boundary never repeats or
        // skips a session started in the same millisecond.
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: Math.min(options.limit ?? SESSIONS_LISTED, SESSIONS_LISTED),
        select: VIEW_SELECT
    });
    return (records as unknown as SessionRecord[]).map(toView);
}

/** One session, or null when this account does not reach it. Deliberately the
 *  same answer for "no such session" and "not yours". */
export async function getSession(sessionId: string, ownerId: string): Promise<SessionView | null> {
    const record = await prisma.agentSession.findFirst({
        where: {
            id: sessionId,
            OR: [{ repo: { ownerId } }, { repoId: null, startedById: ownerId }]
        },
        select: VIEW_SELECT
    });
    return record ? toView(record as unknown as SessionRecord) : null;
}

/** One session by id, unscoped: for the runtime acting on a session its caller
 *  already reached through `getSession`. Never for answering a person. */
export async function sessionViewById(sessionId: string): Promise<SessionView | null> {
    const record = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: VIEW_SELECT
    });
    return record ? toView(record as unknown as SessionRecord) : null;
}

/**
 * One session shared with this account (`agents.session`), read the way its
 * owner sees it, or null without a grant. Only for reading: every control goes
 * through `getSession`, which a grant does not reach.
 */
export async function sharedSession(
    sessionId: string,
    userId: string
): Promise<SessionView | null> {
    const { grantedCapability } = await import("@/lib/access/grants");
    const held = await grantedCapability(userId, "agents.session", sessionId);
    if (!core.atLeast("agents.session", held, "view")) return null;
    const record = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: VIEW_SELECT
    });
    return record ? toView(record as unknown as SessionRecord) : null;
}

export interface SessionCreateInput {
    /** Repositories cloned beside its own checkout. */
    readonly extraRepos?: readonly ExtraRepo[];
    /** The repository, or null for a workspace with nothing checked out. */
    readonly repoId: string | null;
    readonly startedById: string;
    readonly title: string;
    readonly cli: string;
    readonly command: string | null;
    readonly place: core.AgentSessionPlace;
    readonly sharedHome: boolean;
    readonly unattended: boolean | null;
    /** How the agent asks before it acts; absent or null for the place's own rule. */
    readonly permissionMode?: core.SessionPermissionMode | null;
    /** How hard the agent thinks; absent or null for the tool's own default. */
    readonly effort?: core.AgentEffortLevel | null;
    /** Which stored account signs the agent in, or null for whichever resolves. */
    readonly accountId: string | null;
    /** Sign it in with nothing, and let the machine's own login answer. */
    readonly useMachineLogin: boolean;
    /** The provider and model, for a tool that takes them from Polaris. */
    readonly modelChoice?: core.SessionModelChoice | null;
    readonly hostId: string | null;
    /** The paired computer, for `computer`. */
    readonly runnerId?: string | null;
    /** A folder on that computer to work in, for `computer`; empty or absent for none. */
    readonly localFolder?: string;
    readonly baseRef: string;
    readonly taskId: string | null;
    readonly enigma: core.EnigmaSettings | null;
    /** The Polar agent's allow / ask / deny rules, applied where the tool asks. */
    readonly agentPermission?: PermissionRule[] | null;
    /** Created waiting for a free slot rather than starting (`session-queue`). */
    readonly queued?: boolean;
    /** The GitHub issue an automation opened it for. */
    readonly issueNumber?: number | null;
    /** The session it is a fork of. */
    readonly parentId?: string | null;
    /** The session whose agent asked for this one (agent_session_start). */
    readonly spawnedById?: string | null;
    /** The id to create it under: a spare container's, which already carries
     *  the name the session's container is found by. See `session-spares`. */
    readonly id?: string;
    /** The Code environment it runs in (`environments/store.ts`), already
     *  checked as one its starter may use; absent or null for none. */
    readonly environmentId?: string | null;
    /** The organization whose shelf it was started on; absent or null for the
     *  personal one. */
    readonly orgId?: string | null;
}

/**
 * Create the row, and mint the credential the machine will report with.
 *
 * The token is returned once and never stored - only its hash is - so a database
 * dump cannot be replayed as a live reporting credential. The branch is minted
 * here rather than by the runtime because it has to be stable from the moment the
 * session exists: it is what a person looks for in the branch list a week later,
 * and a session that failed to start still has one worth naming.
 */
export async function createSession(
    input: SessionCreateInput
): Promise<{ session: SessionView; token: string }> {
    const token = generateToken();
    const id = input.id ?? crypto.randomUUID();
    const prefix = input.repoId && input.startedById ? await branchPrefixOf(input.startedById) : "";
    const record = await prisma.agentSession.create({
        data: {
            id,
            repoId: input.repoId,
            startedById: input.startedById,
            title: input.title,
            cli: input.cli,
            command: input.command,
            place: input.place,
            sharedHome: input.sharedHome,
            unattended: input.unattended,
            permissionMode: input.permissionMode ?? null,
            effort: input.effort ?? null,
            accountId: input.accountId,
            useMachineLogin: input.useMachineLogin,
            modelProvider: input.modelChoice?.provider ?? null,
            model: input.modelChoice?.model ?? null,
            modelPayer: input.modelChoice?.payer ?? null,
            hostId: input.hostId,
            runnerId: input.place === "computer" ? (input.runnerId ?? null) : null,
            localFolder:
                input.place === "computer" && input.runnerId
                    ? (input.localFolder ?? "").slice(0, 1000)
                    : "",
            baseRef: input.baseRef,
            ...(input.extraRepos?.length
                ? { extraRepos: input.extraRepos.map(({ repo, dir, base }) => ({
                          repo,
                          dir,
                          ...(base ? { base } : {})
                      })) }
                : {}),
            branch: createdSessionBranch(id, input.repoId, input.title, prefix),
            taskId: input.taskId,
            enigma: input.enigma ? JSON.stringify(input.enigma) : null,
            ...(input.agentPermission?.length
                ? { agentPermission: input.agentPermission as unknown as Prisma.InputJsonValue }
                : {}),
            issueNumber: input.issueNumber ?? null,
            parentId: input.parentId ?? null,
            environmentId: input.place === "local" ? (input.environmentId ?? null) : null,
            spawnedById: input.spawnedById ?? null,
            orgId: input.orgId ?? null,
            tokenHash: hashToken(token),
            state: input.queued ? "queued" : "starting"
        },
        select: VIEW_SELECT
    });
    return { session: toView(record as unknown as SessionRecord), token };
}

/**
 * A session that is still live, with a fresh reporting token, for Polaris to
 * bring its machine back up under - or null once it has ended.
 *
 * Only the token's hash is ever stored, so reopening a session on a server that
 * restarted means issuing a new one; the old one is worthless from this moment,
 * which is also the right thing for a token that sat in a file on a machine that
 * went away. Unscoped: the sweep asks, not a person.
 */
export async function reissueSessionToken(
    sessionId: string
): Promise<{ session: SessionView; token: string } | null> {
    const token = generateToken();
    const updated = await prisma.agentSession.updateMany({
        where: { id: sessionId, state: { notIn: ["stopped", "failed"] } },
        data: { tokenHash: hashToken(token) }
    });
    if (updated.count === 0) return null;
    const record = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: VIEW_SELECT
    });
    return record ? { session: toView(record as unknown as SessionRecord), token } : null;
}

/**
 * Put a session that ended back in line to start again: the same record,
 * thread, branch and conversation id, queued until the caller (or the queue)
 * starts it. False when it had not ended - another tab reopened it first - so
 * a double send never starts two machines.
 */
export async function reopenSessionRecord(sessionId: string): Promise<boolean> {
    const updated = await prisma.agentSession.updateMany({
        where: { id: sessionId, state: { in: ["stopped", "failed"] } },
        data: {
            state: "queued",
            error: null,
            detail: "",
            finishedAt: null,
            retiredAt: null,
            containerId: null,
            // This run's own clock. `startedAt` is when it was asked to start,
            // which is its place in the queue (`queueKey`) and what the silence
            // sweep counts from until the new machine reports; the old machine's
            // last report, probe and hook sequence (in that machine's clock)
            // would otherwise fail it as silent or drop its first hooks as stale.
            startedAt: new Date(),
            lastEventAt: null,
            lastEventSeq: null,
            lastAliveAt: null,
            lastProbedAt: null
        }
    });
    return updated.count > 0;
}

/** What a session is told about the agent it changes to. */
export interface SessionAgentChange {
    readonly cli: string;
    readonly accountId: string | null;
    readonly useMachineLogin: boolean;
    readonly modelChoice: core.SessionModelChoice | null;
    readonly surface: "terminal" | "chat";
}

/** Everything on the record that belongs to the agent it has rather than to the
 *  session: put back whole when the change does not go through. */
const AGENT_FIELDS = {
    cli: true,
    command: true,
    accountId: true,
    useMachineLogin: true,
    modelProvider: true,
    model: true,
    modelPayer: true,
    permissionMode: true,
    effort: true,
    surface: true,
    state: true,
    detail: true,
    tokenHash: true,
    vendorSessionId: true,
    transcriptPath: true,
    transcriptFile: true,
    transcriptOffset: true,
    contextTokens: true,
    contextModel: true,
    limitSeq: true,
    limitWaitUntil: true,
    limitRetries: true,
    turnFailedAt: true,
    lastEventAt: true,
    lastEventSeq: true,
    lastAliveAt: true,
    startedAt: true
} as const satisfies Prisma.AgentSessionSelect;

/** The record as it was before a change of agent. Opaque to callers. */
export type SessionAgentBefore = Prisma.AgentSessionGetPayload<{ select: typeof AGENT_FIELDS }> & {
    readonly todos: Prisma.JsonValue;
    readonly contextUsage: Prisma.JsonValue;
    readonly liveState: Prisma.JsonValue;
};

/**
 * Give a live session another agent on its record: the same thread, branch and
 * machine, with nothing left of the last agent's own conversation, limits or
 * settings, and a new reporting token - the outgoing agent's last hooks are
 * refused rather than recorded as the new one's. Null when the session ended or
 * somebody else changed it first, so two presses never start two agents.
 */
export async function changeSessionAgent(
    sessionId: string,
    change: SessionAgentChange
): Promise<{ session: SessionView; token: string; before: SessionAgentBefore } | null> {
    const before = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { ...AGENT_FIELDS, todos: true, contextUsage: true, liveState: true }
    });
    if (!before) return null;
    const token = generateToken();
    const changed = await prisma.agentSession.updateMany({
        where: {
            id: sessionId,
            state: { notIn: ["stopped", "failed", "queued"] },
            cli: before.cli,
            tokenHash: before.tokenHash
        },
        data: {
            cli: change.cli,
            command: null,
            accountId: change.accountId,
            useMachineLogin: change.useMachineLogin,
            modelProvider: change.modelChoice?.provider ?? null,
            model: change.modelChoice?.model ?? null,
            modelPayer: change.modelChoice?.payer ?? null,
            // The last agent's own words for how it asks and how hard it thinks.
            permissionMode: null,
            effort: null,
            surface: change.surface,
            state: "starting",
            detail: "",
            tokenHash: hashToken(token),
            vendorSessionId: null,
            transcriptPath: null,
            transcriptFile: null,
            transcriptOffset: null,
            contextTokens: null,
            contextModel: null,
            contextUsage: Prisma.DbNull,
            todos: Prisma.DbNull,
            liveState: Prisma.DbNull,
            limitSeq: null,
            limitWaitUntil: null,
            limitRetries: 0,
            turnFailedAt: null,
            turnInterruptedAt: null,
            lastEventAt: null,
            lastEventSeq: null,
            lastAliveAt: null,
            startedAt: new Date()
        }
    });
    if (changed.count === 0) return null;
    const session = await sessionViewById(sessionId);
    return session ? { session, token, before } : null;
}

/** Undo `changeSessionAgent` for a session whose old agent is still running. */
export async function restoreSessionAgent(
    sessionId: string,
    token: string,
    before: SessionAgentBefore
): Promise<void> {
    const { todos, contextUsage, liveState, ...rest } = before;
    await prisma.agentSession.updateMany({
        where: { id: sessionId, tokenHash: hashToken(token) },
        data: {
            ...rest,
            todos: (todos as Prisma.InputJsonValue | null) ?? Prisma.DbNull,
            liveState: (liveState as Prisma.InputJsonValue | null) ?? Prisma.DbNull,
            contextUsage: (contextUsage as Prisma.InputJsonValue | null) ?? Prisma.DbNull
        }
    });
    touchSession(sessionId);
}

/**
 * The session a reporting token belongs to, or null.
 *
 * A token stops working the moment its session is over, which is what stops a
 * finished session's credential being replayed to write events into a screen
 * nobody is watching any more.
 */
export async function sessionForToken(token: string): Promise<{
    id: string;
    state: core.AgentSessionState;
    taskId: string | null;
    cli: string;
} | null> {
    if (!token) return null;
    const record = await prisma.agentSession.findUnique({
        where: { tokenHash: hashToken(token) },
        select: { id: true, state: true, taskId: true, cli: true }
    });
    if (!record) return null;
    const state = readState(record.state);
    if (core.isSessionOver(state)) return null;
    return { id: record.id, state, taskId: record.taskId, cli: record.cli };
}

/**
 * The native-engine session a model token belongs to, with the person who
 * started it (whose Polar models it spends), or null. Only a session running
 * Polaris's own engine may call models with its token: a CLI session's token
 * reports events and nothing more, so a token leaked from one of those
 * containers cannot spend anybody's models.
 */
export async function nativeSessionForToken(
    token: string
): Promise<{ id: string; userId: string } | null> {
    if (!token) return null;
    const record = await prisma.agentSession.findUnique({
        where: { tokenHash: hashToken(token) },
        select: { id: true, state: true, cli: true, startedById: true }
    });
    if (!record || record.cli !== NATIVE_ENGINE || !record.startedById) return null;
    if (core.isSessionOver(readState(record.state))) return null;
    return { id: record.id, userId: record.startedById };
}

/** The repository a session works in, as `owner/name`, or null for a workspace
 *  or a session that no longer exists. */
export async function sessionRepository(sessionId: string): Promise<string | null> {
    const record = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { repo: { select: { repoFullName: true } } }
    });
    return record?.repo?.repoFullName ?? null;
}

/** The person who started a session, whose own GitHub sign-in its git pushes
 *  as. Null for a session that no longer exists or that nobody started. */
export async function sessionStarter(sessionId: string): Promise<string | null> {
    const record = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { startedById: true }
    });
    return record?.startedById ?? null;
}

/** Whose work a session is doing: the account that owns the repository it runs
 *  in, or - for a workspace, which has no repository to resolve through - the
 *  person who started it. What the tools it is given act as, so a session can
 *  never reach past the account it belongs to. */
export async function sessionOwner(sessionId: string): Promise<string | null> {
    const record = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { startedById: true, repo: { select: { ownerId: true } } }
    });
    return record?.repo?.ownerId ?? record?.startedById ?? null;
}

/**
 * Record what a session reported.
 *
 * The state is derived from the events rather than sent: a machine says what
 * happened, and what that means is Polaris's to decide. `detail` keeps the last
 * thing worth showing rather than the last event of any kind, so a session that
 * finished a turn still says what it was doing when it did.
 */
export async function recordSessionEvents(
    sessionId: string,
    events: readonly {
        kind: core.AgentSessionEventKind;
        detail: string;
        subject: string;
        /** The subagent fields of the payload (`hookSubagentRef`), when it had any. */
        agentId?: string | null;
        agentType?: string | null;
        ref?: string | null;
    }[],
    /** When the hook ran on the machine; see `core.applySessionEvents`. */
    seq: bigint | null = null
): Promise<core.AgentSessionState | null> {
    if (events.length === 0) return null;
    // Compare-and-set rather than read-then-write: two hooks posted at once
    // used to both read the same state and the slower write won, whatever
    // order the events happened in. The update only lands if the row is still
    // where this read it, and a lost race reads again.
    for (let attempt = 0; attempt < 5; attempt++) {
        const current = await prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: { state: true, lastEventSeq: true }
        });
        if (!current) return null;

        const before = readState(current.state);
        const next = core.applySessionEvents(
            { state: before, seq: current.lastEventSeq },
            events,
            seq
        );
        const spoken = next.stale
            ? undefined
            : [...events].reverse().find((event) => event.detail !== "");

        const applied = await prisma.$transaction(async (tx) => {
            const moved = await tx.agentSession.updateMany({
                where: { id: sessionId, state: current.state, lastEventSeq: current.lastEventSeq },
                data: {
                    state: next.state,
                    lastEventSeq: next.seq,
                    lastEventAt: new Date(),
                    ...(spoken ? { detail: spoken.detail } : {}),
                    ...turnFailureMark(events, next.stale),
                    // A new prompt: what was stopped before it is over.
                    ...(!next.stale && events.some((event) => event.kind === "prompt")
                        ? { turnInterruptedAt: null }
                        : {}),
                    ...(core.isSessionOver(next.state) && !core.isSessionOver(before)
                        ? // Its token goes with it, as `finishSession` clears it.
                          { finishedAt: new Date(), tokenHash: null }
                        : {})
                }
            });
            if (moved.count === 0) return false;
            await tx.agentSessionEvent.createMany({
                data: events.map((event) => ({
                    sessionId,
                    kind: event.kind,
                    detail: event.detail,
                    subject: event.subject,
                    agentId: event.agentId ?? null,
                    agentType: event.agentType ?? null,
                    ref: event.ref ?? null
                }))
            });
            return true;
        });
        if (!applied) continue;
        // The agent moved past its prompt: a button for it would answer nothing.
        if (events.some((event) => settlesPermissions(event.kind)))
            await expirePermissions(sessionId).catch(() => undefined);
        touchSession(sessionId);
        if (!next.stale) await tellOwner(sessionId, before, next.state);
        // A scheduled task waiting on this turn hears how it went. Imported
        // here because the schedules start sessions through this module.
        if (!next.stale && events.some((event) => TURN_SETTLING.has(event.kind)))
            void import("./session-schedule-notices")
                .then((notices) =>
                    notices.noteScheduledTurnsFinished(sessionId, next.state, events)
                )
                .catch(() => undefined);
        // How much the checkout changed, once the turn that wrote it is over.
        if (!next.stale && events.some((event) => TURN_SETTLING.has(event.kind)))
            void import("./session-lines")
                .then((lines) => lines.measureSessionLines(sessionId))
                .catch(() => undefined);
        // Named by a model once a turn ends, whichever way the turn ran (hook,
        // Chat, Codex). Behind the reply: nothing here waits for it.
        if (events.some((event) => event.kind === "turn.end"))
            void import("./session-title")
                .then((titles) => titles.titleSessionAfterTurn(sessionId))
                .catch(() => undefined);
        return next.state;
    }
    console.error(`[agent-session] ${sessionId}: gave up recording events after repeated races`);
    return null;
}

/** The events that end a turn one way or the other, or the whole session. */
const TURN_SETTLING: ReadonlySet<string> = new Set(["turn.end", "turn.failed", "session.end"]);

/**
 * Whether these events leave the latest turn failed: a `turn.failed` marks it,
 * a new prompt or a clean turn end clears it, the last of them winning. Nothing
 * for events that say neither, or for a stale post. Pure.
 */
export function turnFailureMark(
    events: readonly { kind: string }[],
    stale: boolean
): { turnFailedAt?: Date | null } {
    if (stale) return {};
    for (let at = events.length - 1; at >= 0; at--) {
        const kind = events[at]!.kind;
        if (kind === "turn.failed") return { turnFailedAt: new Date() };
        if (kind === "turn.end" || kind === "prompt") return { turnFailedAt: null };
    }
    return {};
}

/** Keep what a hook said about background work and a subagent's cost. Two
 *  tools answering at once are applied one after the other, on a locked row. */
export async function recordSessionBackground(sessionId: string, payload: unknown): Promise<void> {
    if (!applyBackground(NO_LIVE_STATE, payload, 0) && !mayEndTasks(payload)) return;
    const changed = await prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ liveState: unknown }[]>`
            SELECT "liveState" FROM "AgentSession" WHERE "id" = ${sessionId}::uuid FOR UPDATE`;
        if (rows.length === 0) return false;
        const next = applyBackground(storedLiveState(rows[0]!.liveState), payload, Date.now());
        if (!next) return false;
        await tx.agentSession.update({
            where: { id: sessionId },
            data: { liveState: next as unknown as Prisma.InputJsonValue }
        });
        return true;
    });
    if (changed) touchSession(sessionId);
}

/** Keep the agent's todo list as its last todo call wrote it. */
export async function recordSessionTodos(
    sessionId: string,
    todos: readonly { text: string; status: string }[]
): Promise<void> {
    await prisma.agentSession.update({
        where: { id: sessionId },
        data: { todos: todos.map((todo) => ({ text: todo.text, status: todo.status })) },
        select: { id: true }
    });
    touchSession(sessionId);
}

/**
 * Apply one TaskCreate or TaskUpdate to the kept list. Under a row lock,
 * because Claude Code runs several task calls of one message in parallel, and
 * each hook reading the list before the others wrote would drop their tasks.
 */
export async function recordTaskTool(sessionId: string, payload: unknown): Promise<void> {
    const changed = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "AgentSession" WHERE "id" = ${sessionId}::uuid FOR UPDATE`;
        const row = await tx.agentSession.findUnique({
            where: { id: sessionId },
            select: { todos: true }
        });
        if (!row) return false;
        const next = applyTaskTool(payload, storedTodos(row.todos));
        if (!next) return false;
        await tx.agentSession.update({
            where: { id: sessionId },
            data: { todos: next.map((todo) => ({ ...todo })) },
            select: { id: true }
        });
        return true;
    });
    if (changed) touchSession(sessionId);
}

/**
 * Keep the mode the agent reports it is in (Shift+Tab in its terminal, a plan
 * approved, a change from Polaris), so the session shows the one in force.
 * Only on a session that picked a mode: one that left it to the place and to
 * Enigma keeps leaving it, rather than gaining a flag on its next boot.
 */
export async function recordReportedMode(
    sessionId: string,
    mode: core.SessionPermissionMode
): Promise<void> {
    const moved = await prisma.agentSession.updateMany({
        where: { id: sessionId, permissionMode: { not: null }, NOT: { permissionMode: mode } },
        data: { permissionMode: mode }
    });
    if (moved.count > 0) touchSession(sessionId);
}

/**
 * Keep the agent's own conversation id and transcript path, as a hook reported
 * them (already checked by `hookConversation`).
 *
 * Every hook carries them, so this runs on the agent's hot path: the update only
 * matches a row whose values differ, and a session already holding them is one
 * indexed read with nothing written. Latest wins - a cleared conversation is a
 * new id, and that is the one a Resume should reopen.
 */
export async function recordSessionConversation(
    sessionId: string,
    conversation: { vendorSessionId: string | null; transcriptPath: string | null }
): Promise<void> {
    const { vendorSessionId, transcriptPath } = conversation;
    if (vendorSessionId === null && transcriptPath === null) return;
    const differs: Prisma.AgentSessionWhereInput[] = [];
    if (vendorSessionId !== null)
        differs.push({ vendorSessionId: null }, { vendorSessionId: { not: vendorSessionId } });
    if (transcriptPath !== null)
        differs.push({ transcriptPath: null }, { transcriptPath: { not: transcriptPath } });
    await prisma.agentSession.updateMany({
        where: { id: sessionId, OR: differs },
        data: {
            ...(vendorSessionId !== null ? { vendorSessionId } : {}),
            ...(transcriptPath !== null ? { transcriptPath } : {})
        }
    });
}

/** Where a session's conversation lives, for a fork of it to reopen. Unscoped:
 *  the boot asks, for a fork whose start was already checked. */
export async function forkSource(sessionId: string): Promise<{
    cli: string;
    place: string;
    hostId: string | null;
    sharedHome: boolean;
    ownerId: string | null;
    transcriptPath: string | null;
} | null> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: {
            cli: true,
            place: true,
            hostId: true,
            sharedHome: true,
            startedById: true,
            transcriptPath: true
        }
    });
    if (!row) return null;
    return {
        cli: row.cli,
        place: row.place,
        hostId: row.hostId,
        sharedHome: row.sharedHome,
        ownerId: row.startedById,
        transcriptPath: row.transcriptPath
    };
}

/** The agent's own id for the session's conversation, or null for none known. */
export async function sessionVendorId(sessionId: string): Promise<string | null> {
    const row = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { vendorSessionId: true }
    });
    // Checked again on the way out: the column is older than any one build.
    return row && core.isVendorSessionId(row.vendorSessionId) ? row.vendorSessionId : null;
}

/**
 * What the owner hears about a change of state. Only transitions: a session
 * that keeps reporting the same state has nothing new to say, and the waiting
 * notice dedupes itself per episode on top of that.
 */
async function tellOwner(
    sessionId: string,
    before: core.AgentSessionState,
    after: core.AgentSessionState
): Promise<void> {
    // The agent's first word: its tool is installed and signed in now, so its
    // own model list can be read. Imported here because the reader runs
    // commands through the runtime, which imports this module.
    if (before === "starting" && after !== "starting" && !core.isSessionOver(after)) {
        void import("./native-models-service")
            .then((reader) => reader.refreshSessionModelsSoon(sessionId))
            .catch(() => undefined);
    }
    if (after === "waiting") {
        await noticeSessionWaiting(sessionId);
        return;
    }
    if (before === "waiting") await clearSessionWaiting(sessionId);
    if (core.isSessionOver(before) || !core.isSessionOver(after)) return;
    await noticeSessionEnded(sessionId, after === "failed" ? "failed" : "exited");
}

/** How many stored events the subagent tree is read from: the newest, which
 *  covers the turns a reader is looking at without reading a long session whole. */
const SUBAGENT_EVENTS_MOST = 2000;

/** Where a session's subagent wrote its own transcript, as its SubagentStop
 *  said; null before it stopped or when it named none. Unchecked: the reader
 *  (`session-files.ts`) decides whether it is a path it may open. */
export async function subagentTranscriptRef(
    sessionId: string,
    agentId: string
): Promise<string | null> {
    const record = await prisma.agentSessionEvent.findFirst({
        where: { sessionId, agentId, kind: "subagent.end", ref: { not: null } },
        orderBy: { createdAt: "desc" },
        select: { ref: true }
    });
    if (record?.ref) return record.ref;
    // Still working: Claude Code writes it in `subagents/` beside the session's
    // own transcript, the layout its SubagentStop reports.
    const [session, seen] = await Promise.all([
        prisma.agentSession.findUnique({
            where: { id: sessionId },
            select: { cli: true, transcriptPath: true }
        }),
        prisma.agentSessionEvent.findFirst({ where: { sessionId, agentId }, select: { id: true } })
    ]);
    const own = session?.cli === "claude" ? session.transcriptPath : null;
    if (!seen || !own?.endsWith(".jsonl")) return null;
    const file = agentId.startsWith("agent-") ? agentId : `agent-${agentId}`;
    return `${own.slice(0, -".jsonl".length)}/subagents/${file}.jsonl`;
}

/** The events a session's subagent tree is drawn from, oldest first. */
export async function sessionSubagentEvents(
    sessionId: string
): Promise<subagents.StoredSubagentEvent[]> {
    const tools = [...subagents.SUBAGENT_TOOL_KINDS];
    // Never the main agent's own tool calls, which are most of a session.
    const records = await prisma.agentSessionEvent.findMany({
        where: {
            sessionId,
            OR: [
                { kind: { in: [...subagents.SUBAGENT_MARKER_KINDS] } },
                { kind: { in: tools }, agentId: { not: null } },
                { kind: { in: tools }, subject: { in: [...subagents.SUBAGENT_LAUNCHERS] } }
            ]
        },
        orderBy: { createdAt: "desc" },
        take: SUBAGENT_EVENTS_MOST,
        select: {
            kind: true,
            detail: true,
            subject: true,
            agentId: true,
            agentType: true,
            ref: true,
            createdAt: true
        }
    });
    return records
        .map(({ createdAt, ...record }) => ({ ...record, at: createdAt.getTime() }))
        .reverse();
}

/** What a session has reported, oldest first. */
export async function sessionEvents(
    sessionId: string,
    limit = 200
): Promise<{ kind: string; detail: string; subject: string; at: string }[]> {
    // The main agent's own: a subagent's tool calls are its steps in the
    // subagent tree (`sessionSubagentEvents`), not the main agent's.
    const records = await prisma.agentSessionEvent.findMany({
        where: { sessionId, agentId: null },
        orderBy: { createdAt: "desc" },
        take: limit,
        select: { kind: true, detail: true, subject: true, createdAt: true }
    });
    return records
        .map((record) => ({
            kind: record.kind,
            detail: record.detail,
            subject: record.subject,
            at: record.createdAt.toISOString()
        }))
        .reverse();
}

/** Something said in the session, by a person or by Polaris on their behalf. */
export async function addSessionMessage(
    sessionId: string,
    role: "user" | "agent" | "system",
    body: string,
    authorId: string | null = null
): Promise<void> {
    await prisma.agentSessionMessage.create({ data: { sessionId, role, body, authorId } });
    touchSession(sessionId);
}

export async function sessionMessages(
    sessionId: string,
    limit = 100
): Promise<{ id: string; role: string; body: string; authorId: string | null; at: string }[]> {
    const records = await prisma.agentSessionMessage.findMany({
        where: { sessionId, kind: "text" },
        orderBy: { createdAt: "desc" },
        take: limit,
        select: { id: true, role: true, body: true, authorId: true, createdAt: true }
    });
    return records
        .map((record) => ({
            id: record.id,
            role: record.role,
            body: record.body,
            authorId: record.authorId,
            at: record.createdAt.toISOString()
        }))
        .reverse();
}

/**
 * The agent's tool calls and their results, oldest first: the newest `limit`,
 * none older than `since` (the oldest message the thread holds, so the steps
 * never reach further back than what they sit between). One indexed read
 * (`sessionId, createdAt`); the rows were cut to the decoders' bounds when
 * they were stored.
 */
export async function sessionToolRows(
    sessionId: string,
    since: string | null,
    limit = 400
): Promise<{ id: string; kind: string; subject: string; ref: string; body: string; at: string }[]> {
    const records = await prisma.agentSessionMessage.findMany({
        where: {
            sessionId,
            kind: { in: ["tool", "result", "thinking"] },
            ...(since ? { createdAt: { gte: new Date(since) } } : {})
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
        select: { id: true, kind: true, subject: true, ref: true, body: true, createdAt: true }
    });
    return records
        .map(({ createdAt, ...rest }) => ({ ...rest, at: createdAt.toISOString() }))
        .reverse();
}

/**
 * Note that the machine got as far as having a process. False when the session
 * ended while it was coming up - stopped, or failed by the start's own deadline
 * (`startSession`) - so a start that finishes late never puts a session that
 * already ended back on "Starting".
 */
export async function markSessionStarted(
    sessionId: string,
    containerId: string,
    workdir: string
): Promise<boolean> {
    const { count } = await prisma.agentSession.updateMany({
        where: { id: sessionId, state: { notIn: ["stopped", "failed"] } },
        data: {
            containerId,
            workdir,
            // Still starting. The machine has a container; the agent inside it is
            // minutes of cloning and installing away from existing. Writing
            // `idle` here is what put "Waiting for you" on a session that had
            // never run anything - idle means a finished turn, and there had not
            // been one.
            state: "starting",
            startedAt: new Date(),
            // Deliberately not touched. This is when the AGENT last said
            // something, and it has not said anything - setting it to now was
            // what made the honest label impossible to derive, and it hides a
            // session that never reports from the sweep that would end it.
            lastEventAt: null
        }
    });
    return count > 0;
}

/**
 * End a session, for the reason given.
 *
 * The token is cleared rather than left to expire. A session that has stopped has
 * no more events to report, and a credential with nothing left to do is a
 * credential that should not still work.
 */
export async function finishSession(
    sessionId: string,
    state: "stopped" | "failed",
    error: string | null = null,
    /** What actually went wrong, for the session page. Null where the sentence
     *  above already is the whole of it. */
    detail: string | null = null
): Promise<void> {
    await prisma.agentSession.update({
        where: { id: sessionId },
        data: {
            state,
            error,
            // The sentence lives in `detail`, which is the line the list shows;
            // the technical reason lives in `error`, which the session page
            // shows under it. They were the other way round, which is why one of
            // them was never rendered anywhere.
            ...(error ? { detail: error } : {}),
            ...(detail ? { error: detail } : {}),
            tokenHash: null,
            finishedAt: new Date()
        }
    });
    // A failure is said as the session ending on its own.
    if (state === "stopped") {
        // Loaded here: the notice reaches every channel, which this file has no other use for.
        void import("./machine/notices")
            .then((machine) => machine.noticeMachine(sessionId, "stopped"))
            .catch(() => undefined);
    }
}

/** Where a session runs and what it is running, for the runtime. Separate from
 *  the view because none of it belongs on a screen. */
export async function sessionPlacement(sessionId: string): Promise<{
    id: string;
    place: core.AgentSessionPlace;
    hostId: string | null;
    containerId: string | null;
    workdir: string;
    state: core.AgentSessionState;
    cli: string;
    surface: acpProviders.SessionSurface;
} | null> {
    const record = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: {
            id: true,
            cli: true,
            surface: true,
            place: true,
            hostId: true,
            containerId: true,
            workdir: true,
            state: true
        }
    });
    if (!record) return null;
    return {
        id: record.id,
        place: readPlace(record.place),
        hostId: record.hostId,
        containerId: record.containerId,
        workdir: record.workdir,
        state: readState(record.state),
        cli: record.cli,
        surface: acpProviders.readSurface(record.surface)
    };
}

/**
 * The Enigma setup a session runs under, resolved down the tiers.
 *
 * Session, then repository, then that account's defaults for this owner, then the
 * instance's. Nothing resolved is ever stored: the moment it is, changing the
 * instance default stops reaching the sessions that were meant to follow it.
 */
export async function resolveSessionEnigma(sessionId: string): Promise<core.ResolvedEnigma> {
    const session = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: {
            enigma: true,
            startedById: true,
            repo: { select: { enigma: true, gate: true, ownerId: true, repoFullName: true } }
        }
    });
    if (!session) return core.resolveEnigma();

    // A workspace has no repository to resolve through, so the tiers it sees are
    // the account's own and the instance's. Which is the right answer rather
    // than a fallback: those are the only two anybody set for it.
    const owner = session.repo?.ownerId ?? session.startedById;
    if (!owner) return core.resolveEnigma();
    // Through the same helper the defaults screens use: organization tiers are
    // stored under a lowercased login, and a row looked up by the repository's own
    // casing is a tier that silently decides nothing.
    const account = session.repo ? scopeOf(session.repo.repoFullName) : GENERAL_SCOPE;
    const repoTier = withTierGate(
        core.parseEnigmaSettings(session.repo?.enigma ?? null),
        session.repo?.gate
    );
    return resolveEnigmaTiers(owner, account, core.parseEnigmaSettings(session.enigma), repoTier);
}

/**
 * The Enigma setup a session of this account with no repository would run
 * under, for a spare started before the session exists (see `session-spares`).
 *
 * `sessionTier` is what the screen that starts the session asks for - Code
 * turns Enigma on. A session about a repository whose own tier pins another
 * version installs that one after the claim, exactly as it always has; this is
 * only the guess that makes the common case already done.
 */
export async function resolveAccountEnigma(
    ownerId: string,
    sessionTier: core.EnigmaSettings = core.INHERIT_ENIGMA
): Promise<core.ResolvedEnigma> {
    return resolveEnigmaTiers(ownerId, GENERAL_SCOPE, sessionTier, core.INHERIT_ENIGMA);
}

/** The tiers below a session and its repository: the account's, then the
 *  instance's. */
async function resolveEnigmaTiers(
    owner: string,
    account: string,
    sessionTier: core.EnigmaSettings,
    repoTier: core.EnigmaSettings
): Promise<core.ResolvedEnigma> {
    const [tiers, platform] = await Promise.all([
        prisma.agentDefaults.findMany({
            where: { ownerId: owner, scope: { in: [account, GENERAL_SCOPE] } },
            select: { scope: true, enigma: true, gate: true }
        }),
        getPlatformAgentDefaults()
    ]);
    const byScope = (scope: string): core.EnigmaSettings => {
        const row = tiers.find((tier) => tier.scope === scope);
        return row
            ? withTierGate(core.parseEnigmaSettings(row.enigma), row.gate)
            : core.INHERIT_ENIGMA;
    };

    // The instance tier last, and from the setting store rather than from a row:
    // it is an administrator's answer for the whole deployment, so it has no owner
    // to key a row on. Its own `gate` column is folded in the same way the others
    // are, so an administrator who set only that still reaches a session.
    const platformEnigma = withTierGate(platform.enigma, platform.gate);

    return core.resolveEnigma(
        sessionTier,
        repoTier,
        byScope(account),
        byScope(GENERAL_SCOPE),
        platformEnigma
    );
}

/** Sessions that can still be told something: taking one out of a history
 *  would hide work that is still going on. */
const FINISHED_STATES = ["stopped", "failed"];

/**
 * Take a session out of its starter's Polar Code history. Only the person who
 * started it, and only once it has finished; the session itself stays, listed
 * in Agents. False when nothing was taken out.
 */
export async function hideSessionFromPolar(sessionId: string, userId: string): Promise<boolean> {
    const { count } = await prisma.agentSession.updateMany({
        where: { id: sessionId, startedById: userId, state: { in: FINISHED_STATES } },
        data: { polarHiddenAt: new Date() }
    });
    return count > 0;
}

/** Pin sessions in their starter's Polar, or let them go. How many changed. */
export async function pinSessionsInPolar(
    sessionIds: readonly string[],
    userId: string,
    pinned: boolean
): Promise<number> {
    const { count } = await prisma.agentSession.updateMany({
        where: { id: { in: [...sessionIds] }, startedById: userId, polarHiddenAt: null },
        data: { polarPinnedAt: pinned ? new Date() : null }
    });
    return count;
}

/** Take finished sessions out of their starter's Polar Code history. Which ones
 *  went: one still running stays. */
export async function hideSessionsFromPolar(
    sessionIds: readonly string[],
    userId: string
): Promise<string[]> {
    const where = {
        id: { in: [...sessionIds] },
        startedById: userId,
        state: { in: FINISHED_STATES }
    };
    const rows = await prisma.agentSession.findMany({ where, select: { id: true } });
    const ids = rows.map((row) => row.id);
    if (ids.length > 0)
        await prisma.agentSession.updateMany({
            where: { ...where, id: { in: ids } },
            data: { polarHiddenAt: new Date(), polarPinnedAt: null }
        });
    return ids;
}

/** Rename a session its starter started. False when it is not theirs. */
export async function renameSession(
    sessionId: string,
    userId: string,
    title: string
): Promise<boolean> {
    const { count } = await prisma.agentSession.updateMany({
        where: { id: sessionId, startedById: userId },
        data: { title }
    });
    return count > 0;
}

/**
 * Switch a session's automatic pull request feedback (`session-feedback`) on
 * or off, answering what it was before so a caller can put it back. Unscoped:
 * the caller has already checked the session is one it may act on.
 */
export async function setAutoFeedback(sessionId: string, on: boolean): Promise<boolean> {
    const before = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { autoFeedback: true }
    });
    await prisma.agentSession.updateMany({ where: { id: sessionId }, data: { autoFeedback: on } });
    return before?.autoFeedback ?? true;
}
