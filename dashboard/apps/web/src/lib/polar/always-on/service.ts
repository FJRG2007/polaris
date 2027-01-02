/**
 * What the agent screens read and change. Every function takes the signed-in
 * person and checks their level on the agent before anything else.
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { listNotes } from "./memory";
import * as core from "@polaris/core";
import { loadEnv } from "@polaris/config";
import { limitState } from "./spend";
import { dropRunThreads } from "./run-threads";
import { homeThreadId } from "./home-thread";
import { agentChatTree, type AgentChatNode } from "./chat-tree";
import { rateLimit } from "@/lib/rate-limit-service";
import { encryptSecret } from "@polaris/storage";
import { rulesOf } from "@/lib/polar/agents/permissions";
import { isAgentEngine } from "@/lib/polar/agents/store";
import { agentForUser, sharedAgentLevels } from "./access";
import { alwaysOnDb, type AgentRecord, type RunRecord } from "./db";
import { AGENT_LIMIT, POLAR_ENGINE } from "@/lib/polar/agents/shared";
import { kickAlwaysOn, nextScheduled, wake, type WakeResult } from "./engine";
import { newWebhookPublicId, newWebhookSecret } from "@/lib/agents/session-webhook-sign";
import * as shared from "./shared";

export type Refusal =
    "invalid" | "not_found" | "forbidden" | "duplicate" | "limit" | "repo" | "event" | "schedule";

const RUNS_SHOWN = 30;
const RUN_HISTORY_ON_LIST = 200;

const webhookPath = (publicId: string) => `/api/hooks/agents/${publicId}`;

function count<T>(rows: readonly T[], key: (row: T) => string): Map<string, number> {
    const out = new Map<string, number>();
    for (const row of rows) out.set(key(row), (out.get(key(row)) ?? 0) + 1);
    return out;
}

/** The rows of the sidebar: the person's always-on agents and the ones shared
 *  with them, read with one query per table. */
export async function listAlwaysOn(userId: string): Promise<shared.AgentRow[]> {
    const db = alwaysOnDb();
    const granted = await sharedAgentLevels(userId);
    const agents = await db.polarAgent.findMany({
        where: {
            OR: [
                { ownerId: userId, alwaysOn: true },
                // One made or switched on here stays listed while it is off.
                { ownerId: userId, avatar: { not: "" } },
                { id: { in: [...granted.keys()] } }
            ]
        },
        orderBy: { createdAt: "asc" },
        take: AGENT_LIMIT * 2
    });
    if (agents.length === 0) return [];
    const ids = agents.map((agent) => agent.id);
    const [runs, approvals] = await Promise.all([
        db.polarAgentRun.findMany({
            where: { agentId: { in: ids }, userId },
            orderBy: { createdAt: "desc" },
            take: RUN_HISTORY_ON_LIST,
            select: { agentId: true, status: true, seenAt: true, threadId: true, trigger: true }
        }),
        db.polarAgentApproval.findMany({
            where: { agentId: { in: ids }, userId, status: "pending" },
            take: 500,
            select: { agentId: true }
        })
    ]);
    const working = count(
        runs.filter((run) => run.status === "running"),
        (run) => run.agentId
    );
    const waiting = count(approvals, (row) => row.agentId);
    return agents.map((agent) => {
        const own = runs.filter((run) => run.agentId === agent.id);
        return {
            id: agent.id,
            name: agent.name,
            avatar: agent.avatar,
            engine: agent.engine,
            access: agent.ownerId === userId ? "owner" : granted.get(agent.id)!,
            state: shared.agentState({
                alwaysOn: agent.alwaysOn,
                paused: agent.paused,
                working: working.get(agent.id) ?? 0,
                waiting: waiting.get(agent.id) ?? 0
            }),
            unread: own.some(
                (run) => run.seenAt === null && (run.status === "done" || run.status === "failed")
            ),
            threadId: own.find((run) => run.threadId)?.threadId ?? null
        };
    });
}

const runView = (run: RunRecord): shared.RunView => ({
    id: run.id,
    trigger: run.trigger,
    status: run.status,
    input: run.input.slice(0, 500),
    summary: run.summary,
    error: run.error,
    threadId: run.threadId,
    sessionId: run.sessionId,
    taskId: run.taskId,
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    unread: run.seenAt === null && (run.status === "done" || run.status === "failed")
});

async function grantViews(agentId: string): Promise<shared.GrantView[]> {
    const rows = await alwaysOnDb().polarAgentGrant.findMany({
        where: { agentId },
        take: shared.GRANTS_MAX
    });
    const of = (type: string) =>
        rows.filter((row) => row.principalType === type).map((row) => row.principalId);
    const [users, teams, roles] = await Promise.all([
        prisma.user.findMany({
            where: { id: { in: of("user") } },
            select: { id: true, name: true, username: true }
        }),
        prisma.team.findMany({
            where: { id: { in: of("team") } },
            select: { id: true, name: true }
        }),
        prisma.orgRole.findMany({
            where: { id: { in: of("role") } },
            select: { id: true, name: true }
        })
    ]);
    const names = new Map<string, string>([
        ...users.map((user) => [user.id, user.name || user.username || ""] as const),
        ...teams.map((team) => [team.id, team.name] as const),
        ...roles.map((role) => [role.id, role.name] as const)
    ]);
    return rows.map((row) => ({
        principalType: row.principalType as shared.GrantView["principalType"],
        principalId: row.principalId,
        name: names.get(row.principalId) ?? "",
        level: row.level === "edit" ? "edit" : "chat"
    }));
}

/**
 * One agent's page as this person may see it. Runs, approvals and memory are
 * the person's own; its triggers and who it is shared with are the owner's.
 */
/** The chats this person holds with the agent, or null when they may not see it. */
export async function agentChats(userId: string, agentId: string): Promise<AgentChatNode[] | null> {
    if (!(await agentForUser(userId, agentId))) return null;
    const home = homeThreadId(agentId, userId);
    const rows = await prisma.polarThread.findMany({
        where: {
            userId,
            temporary: false,
            OR: [{ agentId, archivedAt: null }, { id: home }]
        },
        select: { id: true, title: true, branchRootId: true, updatedAt: true },
        orderBy: { updatedAt: "desc" },
        take: 100
    });
    return agentChatTree(
        rows.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() })),
        home
    );
}

export async function agentDetail(
    userId: string,
    agentId: string
): Promise<shared.AgentDetail | null> {
    const found = await agentForUser(userId, agentId);
    if (!found) return null;
    const { agent, access } = found;
    const db = alwaysOnDb();
    const [runs, approvals, notes, grants] = await Promise.all([
        db.polarAgentRun.findMany({
            where: { agentId, userId },
            orderBy: { createdAt: "desc" },
            take: RUNS_SHOWN
        }),
        db.polarAgentApproval.findMany({
            where: { agentId, userId, status: "pending" },
            orderBy: { createdAt: "asc" },
            take: 50
        }),
        listNotes(agentId, userId),
        access === "owner" ? grantViews(agentId) : Promise.resolve([])
    ]);
    const owner = access === "owner";
    const limit = agent.alwaysOn && !agent.paused ? await limitState(agent, new Date()) : null;
    const views = runs.map(runView);
    const approvalViews: shared.ApprovalView[] = approvals.map((row) => ({
        id: row.id,
        title: row.title,
        tool: row.tool,
        detail: JSON.stringify(row.input ?? {}),
        createdAt: row.createdAt.toISOString()
    }));
    return {
        id: agent.id,
        name: agent.name,
        avatar: agent.avatar,
        engine: agent.engine,
        access,
        state: shared.agentState({
            alwaysOn: agent.alwaysOn,
            paused: agent.paused,
            working: runs.filter((run) => run.status === "running").length,
            waiting: approvals.length
        }),
        unread: views.some((run) => run.unread),
        threadId: views.find((run) => run.threadId)?.threadId ?? null,
        description: agent.description,
        instructions: access === "chat" ? "" : agent.instructions,
        web: agent.web,
        alwaysOn: agent.alwaysOn,
        paused: agent.paused,
        pausedReason: agent.pausedReason,
        triggers: owner ? shared.triggersOf(agent.triggers) : shared.triggersOf(null),
        limits: shared.limitsOf(agent.limits),
        permission: owner ? rulesOf(agent.permission) : [],
        codeRepoId: owner ? agent.codeRepoId : null,
        codeMode: shared.CODE_MODES.find((mode) => mode === agent.codeMode) ?? "edits",
        delivery: shared.DELIVERIES.find((delivery) => delivery === agent.delivery) ?? "pr",
        webhookPath: owner && agent.hookPublicId ? webhookPath(agent.hookPublicId) : null,
        nextRunAt: agent.nextRunAt?.toISOString() ?? null,
        checkBackAt: agent.checkBackAt?.toISOString() ?? null,
        limit: limit && { reason: limit.reason, resumesAt: limit.resumesAt.toISOString() },
        runs: views,
        approvals: approvalViews,
        notes,
        grants
    };
}

export async function markSeen(userId: string, agentId: string): Promise<void> {
    if (!(await agentForUser(userId, agentId))) return;
    await alwaysOnDb().polarAgentRun.updateMany({
        where: { agentId, userId, seenAt: null, status: { in: ["done", "failed"] } },
        data: { seenAt: new Date() }
    });
}

/** The person's saved agents that are not on the list yet, to switch one on. */
export async function switchableAgents(userId: string): Promise<{ id: string; name: string }[]> {
    const rows = await alwaysOnDb().polarAgent.findMany({
        where: { ownerId: userId, alwaysOn: false, avatar: "" },
        orderBy: { createdAt: "asc" },
        take: AGENT_LIMIT,
        select: { id: true, name: true }
    });
    return rows.map(({ id, name }) => ({ id, name }));
}

export async function createAlwaysOn(
    userId: string,
    raw: unknown,
    orgId: string | null
): Promise<{ id: string } | Refusal> {
    const input = shared.createSchema.safeParse(raw);
    if (!input.success) return "invalid";
    const db = alwaysOnDb();
    if ((await db.polarAgent.count({ where: { ownerId: userId } })) >= AGENT_LIMIT) return "limit";
    try {
        const row = await db.polarAgent.create({
            data: { ownerId: userId, orgId, ...input.data, alwaysOn: true }
        });
        return { id: row.id };
    } catch (error) {
        if ((error as { code?: string }).code === "P2002") return "duplicate";
        throw error;
    }
}

/** The events the person may have an agent wake on. */
async function eventsOf(userId: string) {
    const [{ actingUser }, { appEventViews }] = await Promise.all([
        import("@/lib/mcp/acting-user"),
        import("@/lib/automations/app-events")
    ]);
    const user = await actingUser(userId);
    return user ? appEventViews(user) : [];
}

/** What the owner's settings offer: the events and their repositories. */
export async function ownerChoices(userId: string) {
    const { firstRepoPage } = await import("@/lib/agents/repo-options");
    const [events, repos] = await Promise.all([eventsOf(userId), firstRepoPage(userId)]);
    return {
        events: events.map(({ name, label, appName }) => ({ name, label, appName })),
        repos: repos.items
    };
}

async function ownerChanges(
    userId: string,
    agent: AgentRecord,
    patch: shared.AgentPatch
): Promise<Record<string, unknown> | Refusal> {
    const data: Record<string, unknown> = { ...patch };
    if (patch.engine !== undefined && !isAgentEngine(patch.engine)) return "invalid";
    // The account and models belong to the engine they were picked for.
    if (
        patch.engine !== undefined &&
        patch.engine !== agent.engine &&
        patch.engine !== POLAR_ENGINE
    )
        data.account = null;
    if (patch.codeRepoId) {
        const repo = await prisma.agentRepo.findFirst({
            where: { id: patch.codeRepoId, ownerId: userId },
            select: { id: true }
        });
        if (!repo) return "repo";
    }
    if (patch.triggers) {
        const { schedule, events } = patch.triggers;
        if (schedule) {
            try {
                core.nextCronRun(core.parseCron(schedule.cron), new Date(), schedule.timezone);
            } catch {
                return "schedule";
            }
        }
        const before = new Set(agent.eventNames);
        const added = events.filter((name) => !before.has(name));
        if (added.length > 0) {
            const allowed = new Set((await eventsOf(userId)).map((view) => view.name));
            if (added.some((name) => !allowed.has(name))) return "event";
        }
        data.eventNames = events;
        if (patch.triggers.webhook && !agent.hookPublicId) {
            // A new address with a new secret; the secret is shown when asked for.
            const blob = encryptSecret(newWebhookSecret(), loadEnv().POLARIS_MASTER_KEY);
            Object.assign(data, {
                hookPublicId: newWebhookPublicId(),
                hookSecret: blob.ciphertext,
                hookNonce: blob.nonce,
                hookKeyId: blob.keyId
            });
        }
        if (!patch.triggers.webhook)
            Object.assign(data, {
                hookPublicId: null,
                hookSecret: null,
                hookNonce: null,
                hookKeyId: null
            });
    }
    const alwaysOn = patch.alwaysOn ?? agent.alwaysOn;
    if (patch.alwaysOn && !agent.avatar && !patch.avatar) data.avatar = "bot";
    if (patch.triggers !== undefined || patch.alwaysOn !== undefined) {
        data.nextRunAt = alwaysOn
            ? nextScheduled(patch.triggers ?? agent.triggers, new Date())
            : null;
    }
    if (patch.alwaysOn === false) Object.assign(data, { checkBackAt: null, checkBackNote: null });
    return data;
}

export async function updateAlwaysOn(
    userId: string,
    agentId: string,
    raw: unknown
): Promise<Refusal | null> {
    const found = await agentForUser(userId, agentId);
    if (!found) return "not_found";
    const input = shared.patchSchema.safeParse(raw);
    if (!input.success) return "invalid";
    const { agent, access } = found;
    if (access === "chat") return "forbidden";
    let data: Record<string, unknown> = { ...input.data };
    if (access === "owner") {
        const owned = await ownerChanges(userId, agent, input.data);
        if (typeof owned === "string") return owned;
        data = owned;
    } else {
        const keys = Object.keys(input.data) as (keyof shared.AgentPatch)[];
        if (keys.some((key) => !shared.EDITOR_FIELDS.has(key))) return "forbidden";
        // What it does by itself runs as the owner: somebody else's new
        // instructions wait for the owner to resume it.
        const changed =
            input.data.instructions !== undefined && input.data.instructions !== agent.instructions;
        if (changed && agent.alwaysOn)
            Object.assign(data, { paused: true, pausedReason: "edited" });
    }
    try {
        await alwaysOnDb().polarAgent.update({ where: { id: agent.id }, data });
        return null;
    } catch (error) {
        if ((error as { code?: string }).code === "P2002") return "duplicate";
        throw error;
    }
}

export async function setPaused(
    userId: string,
    agentId: string,
    paused: boolean
): Promise<Refusal | null> {
    const found = await agentForUser(userId, agentId);
    if (!found) return "not_found";
    if (found.access !== "owner") return "forbidden";
    await alwaysOnDb().polarAgent.update({
        where: { id: agentId },
        data: paused
            ? { paused: true, pausedReason: "person" }
            : // From now: what came due while it was paused does not all fire at once.
              {
                  paused: false,
                  pausedReason: null,
                  failures: 0,
                  nextRunAt: nextScheduled(found.agent.triggers, new Date())
              }
    });
    return null;
}

/** A message to the agent, or "run now": anybody it is shared with, as themselves. */
export async function askAgent(
    userId: string,
    agentId: string,
    message: string,
    threadId: string | null = null
): Promise<WakeResult | { refused: "not_found" }> {
    const found = await agentForUser(userId, agentId);
    if (!found) return { refused: "not_found" };
    if (threadId) {
        const mine = await prisma.polarThread.findFirst({
            where: { id: threadId, userId, agentId },
            select: { id: true }
        });
        if (!mine) return { refused: "not_found" };
    }
    // A run is the asker's and paid by them; a paused agent takes nothing.
    const allowed = await rateLimit(`polar-agent-ask:${userId}`, 30, 60_000);
    if (!allowed.ok) return { refused: "full" };
    const result = await wake({
        agentId,
        userId,
        trigger: message.trim() ? "message" : "manual",
        input: message.trim(),
        threadId
    });
    if ("runId" in result) kickAlwaysOn();
    return result;
}

/** Forget what the agent holds for this person: memory, runs, their chats.
 *  The owner's reset also drops its check-back and failure count. */
export async function resetAgent(userId: string, agentId: string): Promise<Refusal | null> {
    const found = await agentForUser(userId, agentId);
    if (!found) return "not_found";
    const db = alwaysOnDb();
    const where = { agentId, userId };
    const threads = await db.polarAgentRun.findMany({
        where: { ...where, threadId: { not: null } },
        select: { threadId: true }
    });
    await prisma.polarThread.deleteMany({
        where: { userId, id: { in: threads.map((row) => row.threadId!) } }
    });
    await db.polarAgentRun.deleteMany({ where });
    await db.polarAgentNote.deleteMany({ where });
    if (found.access === "owner") {
        await db.polarAgent.update({
            where: { id: agentId },
            data: {
                checkBackAt: null,
                checkBackNote: null,
                failures: 0,
                leaseUntil: null,
                leaseRunId: null
            }
        });
    }
    return null;
}

export async function deleteAlwaysOn(userId: string, agentId: string): Promise<Refusal | null> {
    const found = await agentForUser(userId, agentId);
    if (!found) return "not_found";
    if (found.access !== "owner") return "forbidden";
    const db = alwaysOnDb();
    // Once the runs are gone, nothing else knows which chats were theirs.
    await dropRunThreads(
        await db.polarAgentRun.findMany({
            where: { agentId, threadId: { not: null } },
            select: { id: true, userId: true, trigger: true, threadId: true }
        })
    );
    await db.polarAgent.deleteMany({ where: { id: agentId, ownerId: userId } });
    return null;
}

/** Whether a principal is one this agent may be handed to: its organization's
 *  teams and roles, or the owner's when nobody's organization owns it. */
async function mayHandTo(
    ownerId: string,
    agent: AgentRecord,
    type: string,
    id: string
): Promise<boolean> {
    if (type === "user") {
        const { polarUsersAmong } = await import("@/lib/polar/access");
        const { findPeople } = await import("@/lib/people-search");
        const user = await prisma.user.findUnique({
            where: { id },
            select: { username: true, name: true }
        });
        const query = user?.username || user?.name;
        if (!query) return false;
        const found = await findPeople({ id: ownerId }, query, {
            reachableOnly: true,
            reachable: polarUsersAmong
        });
        return found.people.some((person) => person.id === id);
    }
    const { memberOrgIds } = await import("@/lib/orgs/org-service");
    const orgIds = agent.orgId ? [agent.orgId] : await memberOrgIds(ownerId);
    const where = { id, orgId: { in: orgIds } };
    const row =
        type === "team"
            ? await prisma.team.findFirst({ where, select: { id: true } })
            : await prisma.orgRole.findFirst({ where, select: { id: true } });
    return row !== null;
}

export async function shareAgent(
    userId: string,
    agentId: string,
    raw: unknown
): Promise<Refusal | null> {
    const found = await agentForUser(userId, agentId);
    if (!found) return "not_found";
    if (found.access !== "owner") return "forbidden";
    const input = shared.grantSchema.safeParse(raw);
    if (!input.success) return "invalid";
    const { principalType, principalId, level } = input.data;
    if (principalType === "user" && principalId === userId) return "invalid";
    const db = alwaysOnDb();
    const key = { agentId, principalType, principalId };
    const held = await db.polarAgentGrant.findFirst({ where: key });
    if (!held) {
        if ((await db.polarAgentGrant.count({ where: { agentId } })) >= shared.GRANTS_MAX)
            return "limit";
        if (!(await mayHandTo(userId, found.agent, principalType, principalId))) return "not_found";
    }
    await db.polarAgentGrant.upsert({
        where: { agentId_principalType_principalId: key },
        create: { ...key, level },
        update: { level }
    });
    return null;
}

export async function unshareAgent(
    userId: string,
    agentId: string,
    principalId: string
): Promise<Refusal | null> {
    const found = await agentForUser(userId, agentId);
    if (!found) return "not_found";
    // The owner takes anybody off; a person may take themselves off.
    if (found.access !== "owner" && principalId !== userId) return "forbidden";
    await alwaysOnDb().polarAgentGrant.deleteMany({ where: { agentId, principalId } });
    return null;
}

/** The teams and roles the owner can pick. */
export async function shareGroups(userId: string, agentId: string) {
    const found = await agentForUser(userId, agentId);
    if (!found || found.access !== "owner") return null;
    const [{ groupCandidates }, { memberOrgIds }] = await Promise.all([
        import("@/lib/access/sharing-service"),
        import("@/lib/orgs/org-service")
    ]);
    return groupCandidates(found.agent.orgId ? [found.agent.orgId] : await memberOrgIds(userId));
}

/** The webhook's signing secret, for the owner to give to what will post. */
export async function webhookSecret(userId: string, agentId: string): Promise<string | null> {
    const found = await agentForUser(userId, agentId);
    if (!found || found.access !== "owner") return null;
    const { openHookSecret } = await import("./triggers");
    return openHookSecret(found.agent);
}
