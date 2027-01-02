/**
 * Reading and changing the company rules. The whole deployment's ("everyone")
 * is an administrator's; an organization's, its teams' and its roles' are for
 * whoever holds its `polar.manage`. Every change is written to the audit log.
 * Server-only.
 */

import { companyDb } from "./db";
import * as shared from "./shared";
import { prisma } from "@polaris/db";
import { decideRequest } from "./requests";
import type { SessionUser } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { requireOrgPermission } from "@/lib/orgs/org-service";
import { periodStart, NOBODY_ID, type Metric, type Period, type ScopeType, type LimitScopeType } from "./rules";

export class CompanyRefused extends Error {}

/** Most rows of each kind one screen reads. */
const MOST = 200;

/** The scope asked for, or a refusal. */
async function scopeFor(user: SessionUser, input: unknown, write: boolean): Promise<shared.AccessScope> {
    const parsed = shared.scopeSchema.safeParse(input);
    if (!parsed.success || (write && user.viewingAs)) throw new CompanyRefused();
    if (!(await mayManage(user, parsed.data.level === "org" ? parsed.data.ownerId : null)))
        throw new CompanyRefused();
    return parsed.data;
}

async function mayManage(user: SessionUser, orgId: string | null): Promise<boolean> {
    if (orgId === null) return user.isAdmin;
    return requireOrgPermission(user, orgId, "polar.manage").then(
        () => true,
        () => false
    );
}

const orgOf = (scope: shared.AccessScope): string | null => (scope.level === "org" ? scope.ownerId : null);

/** The groups a scope may write rules for, with their names. */
async function groupsOf(scope: shared.AccessScope): Promise<{ scopeType: ScopeType; scopeId: string; name: string }[]> {
    if (scope.level === "instance") return [{ scopeType: "everyone", scopeId: NOBODY_ID, name: "" }];
    const [org, teams, roles] = await Promise.all([
        prisma.organization.findUnique({ where: { id: scope.ownerId }, select: { name: true } }),
        prisma.team.findMany({
            where: { orgId: scope.ownerId },
            select: { id: true, name: true },
            orderBy: { name: "asc" },
            take: MOST
        }),
        prisma.orgRole.findMany({
            where: { orgId: scope.ownerId },
            select: { id: true, name: true },
            orderBy: { name: "asc" },
            take: MOST
        })
    ]);
    return [
        { scopeType: "org", scopeId: scope.ownerId, name: org?.name ?? "" },
        ...teams.map((team) => ({ scopeType: "team" as const, scopeId: team.id, name: team.name })),
        ...roles.map((role) => ({ scopeType: "role" as const, scopeId: role.id, name: role.name }))
    ];
}

/** The people a scope may give a limit of their own. */
async function peopleOf(scope: shared.AccessScope): Promise<{ id: string; name: string }[]> {
    const where =
        scope.level === "instance" ? {} : { orgMemberships: { some: { orgId: scope.ownerId } } };
    const rows =
        scope.level === "instance"
            ? await prisma.user.findMany({ where, select: { id: true, name: true, username: true }, orderBy: { username: "asc" }, take: MOST })
            : (
                  await prisma.organizationMember.findMany({
                      where: { orgId: scope.ownerId },
                      select: { user: { select: { id: true, name: true, username: true } } },
                      take: MOST
                  })
              ).map((row) => row.user);
    return rows.map((row) => ({ id: row.id, name: row.name || row.username || "" }));
}

/** The always-on agents a scope's rules may name: the organization's, or the
 *  ones offered to the whole deployment. */
async function agentsOf(scope: shared.AccessScope): Promise<{ id: string; name: string }[]> {
    const agents = prisma.polarAgent as unknown as {
        findMany(args: Record<string, unknown>): Promise<{ id: string; name: string }[]>;
    };
    return agents.findMany({
        where: scope.level === "org" ? { orgId: scope.ownerId, alwaysOn: true } : { shared: true, alwaysOn: true },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
        take: MOST
    });
}

async function providersFor(userId: string): Promise<shared.ProviderChoice[]> {
    const [{ polarCatalogue }, { polarAccessFor }] = await Promise.all([
        import("@/lib/polar/models"),
        import("@/lib/polar/access")
    ]);
    // Everything the person writing the rules can see, whatever holds them.
    const access = { ...(await polarAccessFor(userId)), company: undefined };
    const options = await polarCatalogue(userId, access).catch(() => []);
    return options.map((option) => ({
        slug: option.provider,
        name: option.name,
        models: option.models.map((model) => ({ id: model.model, name: model.name }))
    }));
}

export async function accessPage(user: SessionUser, input: unknown): Promise<shared.AccessPage> {
    const scope = await scopeFor(user, input, false);
    const orgId = orgOf(scope);
    const db = companyDb();
    const [groups, policies, limits, pending, agents, people, providers] = await Promise.all([
        groupsOf(scope),
        db.polarAccessPolicy.findMany({ where: { orgId }, take: 1000 }),
        db.polarSpendLimit.findMany({ where: { orgId }, take: MOST }),
        db.polarLimitRequest.findMany({
            where: { orgId, status: "pending" },
            orderBy: { createdAt: "asc" },
            take: MOST
        }),
        agentsOf(scope),
        peopleOf(scope),
        providersFor(user.id)
    ]);
    const counters = limits.length
        ? await db.polarSpendCounter.findMany({
              where: {
                  OR: limits.map((limit) => ({
                      limitId: limit.id,
                      userId: NOBODY_ID,
                      periodStart: periodStart(limit.period as Period)
                  }))
              }
          })
        : [];
    const names = new Map([...groups.map((g) => [g.scopeId, g.name] as const), ...people.map((p) => [p.id, p.name] as const)]);
    return {
        groups: groups.map((group) => {
            const row = policies.find((p) => p.scopeType === group.scopeType && p.scopeId === group.scopeId);
            const parsed = row ? shared.savePolicySchema.shape.policy.safeParse(row.rules) : null;
            return { ...group, policy: parsed?.success ? parsed.data : null };
        }),
        limits: limits.map((limit) => {
            const counter = counters.find((row) => row.limitId === limit.id);
            return {
                id: limit.id,
                scopeType: limit.scopeType as LimitScopeType,
                scopeId: limit.scopeId,
                name: names.get(limit.scopeId) ?? "",
                provider: limit.provider,
                model: limit.model,
                metric: limit.metric as Metric,
                period: limit.period as Period,
                amount: limit.amount,
                used: limit.scopeType === "org" ? (counter?.used ?? 0) : null,
                unpriced: counter?.unpriced ?? 0
            };
        }),
        requests: pending.flatMap((request) => {
            const limit = limits.find((entry) => entry.id === request.limitId);
            return limit
                ? [
                      {
                          id: request.id,
                          who: names.get(request.userId) ?? "",
                          metric: limit.metric as Metric,
                          period: limit.period as Period,
                          amount: limit.amount
                      }
                  ]
                : [];
        }),
        agents,
        people,
        providers
    };
}

async function audit(user: SessionUser, action: string, targetId: string, orgId: string | null, metadata: Record<string, unknown>) {
    await recordAudit({
        actorId: user.id,
        action,
        targetType: "polar_access",
        targetId,
        orgId: orgId ?? undefined,
        sessionId: user.sessionId,
        metadata
    });
}

/** Refuses a group or person that is not the scope's. */
async function held(scope: shared.AccessScope, scopeType: LimitScopeType, scopeId: string): Promise<void> {
    if (scopeType === "user") {
        const found =
            scope.level === "instance"
                ? await prisma.user.findUnique({ where: { id: scopeId }, select: { id: true } })
                : await prisma.organizationMember.findFirst({
                      where: { orgId: scope.ownerId, userId: scopeId },
                      select: { id: true }
                  });
        if (!found) throw new CompanyRefused();
        return;
    }
    const groups = await groupsOf(scope);
    if (!groups.some((group) => group.scopeType === scopeType && group.scopeId === scopeId)) throw new CompanyRefused();
}

export async function savePolicy(user: SessionUser, scopeInput: unknown, input: unknown): Promise<void> {
    const scope = await scopeFor(user, scopeInput, true);
    const { scopeType, scopeId, policy } = shared.savePolicySchema.parse(input);
    await held(scope, scopeType, scopeId);
    const orgId = orgOf(scope);
    const db = companyDb();
    if (policy === null) {
        await db.polarAccessPolicy.deleteMany({ where: { scopeType, scopeId, orgId } });
    } else {
        // Only agents this scope offers: a rule that names one gives it.
        const offered = policy.agents ? new Set((await agentsOf(scope)).map((agent) => agent.id)) : null;
        const next = { ...policy, agents: policy.agents?.filter((id) => offered!.has(id)) ?? null };
        await db.polarAccessPolicy.upsert({
            where: { scopeType_scopeId: { scopeType, scopeId } },
            create: { scopeType, scopeId, orgId, rules: next, updatedById: user.id },
            update: { rules: next, updatedById: user.id }
        });
    }
    await audit(user, policy ? "polar.access.saved" : "polar.access.removed", scopeId, orgId, {
        group: scopeType,
        rules: policy
    });
}

export async function saveLimit(user: SessionUser, scopeInput: unknown, input: unknown): Promise<void> {
    const scope = await scopeFor(user, scopeInput, true);
    const limit = shared.saveLimitSchema.parse(input);
    await held(scope, limit.scopeType, limit.scopeId);
    const orgId = orgOf(scope);
    const { amount, ...key } = limit;
    // A person's row is one per person, so another scope's is left alone.
    const existing = await companyDb().polarSpendLimit.findMany({ where: key, take: 1 });
    if (existing[0] && existing[0].orgId !== orgId) throw new CompanyRefused();
    await companyDb().polarSpendLimit.upsert({
        where: { scopeType_scopeId_provider_model_metric_period: key },
        create: { ...key, orgId, amount },
        update: { amount }
    });
    await audit(user, "polar.limit.saved", limit.scopeId, orgId, { ...limit });
}

export async function removeLimit(user: SessionUser, scopeInput: unknown, id: string): Promise<void> {
    const scope = await scopeFor(user, scopeInput, true);
    const orgId = orgOf(scope);
    const removed = await companyDb().polarSpendLimit.deleteMany({ where: { id, orgId } });
    if (removed.count > 0) await audit(user, "polar.limit.removed", id, orgId, {});
}

export async function decide(user: SessionUser, input: unknown): Promise<boolean> {
    if (user.viewingAs) throw new CompanyRefused();
    const { id, approve, amount } = shared.decideSchema.parse(input);
    if (approve && amount === undefined) throw new CompanyRefused();
    const done = await decideRequest(
        user.id,
        id,
        approve ? { approve, amount: amount! } : { approve },
        (orgId) => mayManage(user, orgId)
    );
    if (done) await audit(user, "polar.limit.request_decided", done.limitId, done.orgId, { approve, amount, userId: done.userId });
    return done !== null;
}
