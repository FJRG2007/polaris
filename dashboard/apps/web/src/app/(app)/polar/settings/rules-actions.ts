"use server";

/**
 * Polar settings > Rules. Every action names its list and is held to
 * `rulesScope`; every input is parsed.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { requireUser } from "@/lib/session";
import * as store from "@/lib/polar/rules/store";
import * as log from "@/lib/polar/rules/matches";
import { polarAccessFor } from "@/lib/polar/access";
import { polarCatalogue } from "@/lib/polar/models";
import { grantRuleAsk } from "@/lib/polar/rules/guard";
import { ruleInputSchema, type Rule } from "@/lib/polar/rules/schema";
import { trySchema, tryRules, type TryResult } from "@/lib/polar/rules/try";
import {
    rulesScope,
    scopeChoices,
    RulesAccessError,
    type ScopeChoice
} from "@/lib/polar/rules/access";

export type RulesResult<T> =
    | { ok: true; value: T }
    | { ok: false; error: "refused" | "invalid" | "stale" | "full" | "failed" };

type Refusal = Extract<RulesResult<never>, { ok: false }>["error"];
const fail = (error: Refusal): { ok: false; error: Refusal } => ({ ok: false, error });
const done = <T>(value: T): RulesResult<T> => ({ ok: true, value });

async function guarded<T>(run: () => Promise<RulesResult<T>>): Promise<RulesResult<T>> {
    try {
        return await run();
    } catch (error) {
        if (error instanceof RulesAccessError) return fail("refused");
        if (error instanceof z.ZodError) return fail("invalid");
        console.error("polar rules: action failed", error instanceof Error ? error.message : error);
        return fail("failed");
    }
}

const id = z.string().uuid();

export interface RulesPage {
    rules: Rule[];
    counts: Record<string, number>;
    deleted: Array<{ id: string; name: string; version: number }>;
    retentionDays: number;
}

export async function rulesScopesAction(): Promise<RulesResult<ScopeChoice[]>> {
    return guarded(async () => done(await scopeChoices(await requireUser())));
}

export async function rulesPageAction(input: unknown): Promise<RulesResult<RulesPage>> {
    return guarded(async () => {
        const scope = await rulesScope(await requireUser(), input, false);
        const [rules, counts, deleted, retentionDays] = await Promise.all([
            store.listRules(scope),
            log.matchCounts(scope),
            store.deletedRules(scope),
            log.retentionDays()
        ]);
        return done({ rules, counts, deleted, retentionDays });
    });
}

export async function saveRuleAction(
    input: unknown,
    rule: unknown,
    existing: { id: string; version: number } | null
): Promise<RulesResult<null>> {
    return guarded(async () => {
        const user = await requireUser();
        const scope = await rulesScope(user, input, true);
        const parsed = ruleInputSchema.parse(rule);
        if (!existing) {
            return (await store.createRule(scope, parsed, user)) === "full"
                ? fail("full")
                : done(null);
        }
        const saved = await store.updateRule(
            scope,
            id.parse(existing.id),
            z.number().int().parse(existing.version),
            parsed,
            user
        );
        return saved === "ok" ? done(null) : fail("stale");
    });
}

export async function deleteRuleAction(input: unknown, ruleId: string): Promise<RulesResult<null>> {
    return guarded(async () => {
        const user = await requireUser();
        const scope = await rulesScope(user, input, true);
        return (await store.removeRule(scope, id.parse(ruleId), user)) ? done(null) : fail("stale");
    });
}

export async function reorderRulesAction(
    input: unknown,
    ids: string[]
): Promise<RulesResult<null>> {
    return guarded(async () => {
        const scope = await rulesScope(await requireUser(), input, true);
        await store.reorderRules(scope, z.array(id).max(1000).parse(ids));
        return done(null);
    });
}

export async function ruleVersionsAction(
    input: unknown,
    ruleId: string
): Promise<RulesResult<store.VersionView[]>> {
    return guarded(async () => {
        const scope = await rulesScope(await requireUser(), input, false);
        return done(await store.ruleVersions(scope, id.parse(ruleId)));
    });
}

export async function restoreRuleAction(
    input: unknown,
    ruleId: string,
    version: number
): Promise<RulesResult<null>> {
    return guarded(async () => {
        const user = await requireUser();
        const scope = await rulesScope(user, input, true);
        const restored = await store.restoreVersion(
            scope,
            id.parse(ruleId),
            z.number().int().min(1).parse(version),
            user
        );
        return restored ? done(null) : fail("stale");
    });
}

export async function ruleMatchesAction(
    input: unknown,
    filter: unknown
): Promise<RulesResult<{ rows: log.MatchView[]; next: string | null }>> {
    return guarded(async () => {
        const scope = await rulesScope(await requireUser(), input, false);
        return done(await log.listMatches(scope, log.matchFilterSchema.parse(filter)));
    });
}

export async function setRulesRetentionAction(days: number): Promise<RulesResult<null>> {
    return guarded(async () => {
        await rulesScope(await requireUser(), { level: "instance" }, true);
        await log.setRetentionDays(log.retentionSchema.parse(days));
        return done(null);
    });
}

export async function tryRulesAction(
    input: unknown,
    sample: unknown,
    draft: unknown
): Promise<RulesResult<TryResult>> {
    return guarded(async () => {
        const user = await requireUser();
        const scope = await rulesScope(user, input, false);
        const stored = await store.listRules(scope);
        const editing = draft
            ? z.object({ id: z.string().max(40), rule: ruleInputSchema }).parse(draft)
            : null;
        // The rule being written is tried alone, before it is saved.
        const rules: Rule[] = editing
            ? [
                  {
                      ...editing.rule,
                      id: editing.id,
                      level: scope.level,
                      ownerId: scope.ownerId,
                      position: 1,
                      version: 1
                  }
              ]
            : stored;
        const subject = {
            userId: scope.level === "user" ? scope.ownerId : null,
            orgIds: scope.level === "org" ? [scope.ownerId] : [],
            teamIds: [],
            apiKeyId: null,
            agentId: null
        };
        return done(tryRules(rules, subject, trySchema.parse(sample)));
    });
}

export interface Named {
    id: string;
    label: string;
}
export interface RuleSubjects {
    teams: Named[];
    users: Named[];
    apiKeys: Named[];
    agents: Named[];
    providers: Array<{ id: string; label: string; models: Named[] }>;
}

const MOST = 200;

/** What a rule of this list can name. */
export async function ruleSubjectsAction(
    input: unknown,
    search: string
): Promise<RulesResult<RuleSubjects>> {
    return guarded(async () => {
        const user = await requireUser();
        const scope = await rulesScope(user, input, false);
        const q = z.string().max(80).parse(search).trim();
        const named = q ? { name: { contains: q, mode: "insensitive" as const } } : {};
        const org = scope.level === "org" ? scope.ownerId : null;
        const [teams, users, apiKeys, agents, catalogue] = await Promise.all([
            scope.level === "user"
                ? []
                : prisma.team.findMany({
                      where: { ...(org ? { orgId: org } : {}), ...named },
                      select: { id: true, name: true },
                      orderBy: { name: "asc" },
                      take: MOST
                  }),
            scope.level === "user"
                ? []
                : prisma.user.findMany({
                      where: {
                          ...named,
                          ...(org
                              ? {
                                    OR: [
                                        { orgMemberships: { some: { orgId: org } } },
                                        { ownedOrgs: { some: { id: org } } }
                                    ]
                                }
                              : {})
                      },
                      select: { id: true, name: true },
                      orderBy: { name: "asc" },
                      take: MOST
                  }),
            // Keys are named by their owner's list; a wider list reaches them by search only.
            scope.level === "user" || (scope.level === "instance" && q)
                ? prisma.apiKey.findMany({
                      where: { ...(scope.level === "user" ? { userId: user.id } : {}), ...named },
                      select: { id: true, name: true },
                      orderBy: { name: "asc" },
                      take: MOST
                  })
                : [],
            prisma.polarAgent.findMany({
                where: { ownerId: user.id, ...named },
                select: { id: true, name: true },
                orderBy: { name: "asc" },
                take: MOST
            }),
            polarCatalogue(user.id, await polarAccessFor(user.id))
        ]);
        const shape = (rows: Array<{ id: string; name: string }>) =>
            rows.map((row) => ({ id: row.id, label: row.name }));
        return done({
            teams: shape(teams),
            users: shape(users),
            apiKeys: shape(apiKeys),
            agents: shape(agents),
            providers: catalogue.map((provider) => ({
                id: provider.provider,
                label: provider.name,
                models: provider.models.map((model) => ({ id: model.model, label: model.name }))
            }))
        });
    });
}

/** "Send anyway", for the question a rule asked this person. */
export async function grantRuleAskAction(ask: string): Promise<RulesResult<null>> {
    return guarded(async () => {
        const user = await requireUser();
        if (user.viewingAs || !(await polarAccessFor(user.id)).use) return fail("refused");
        await grantRuleAsk(
            user.id,
            z
                .string()
                .regex(/^[0-9a-f]{64}$/)
                .parse(ask)
        );
        return done(null);
    });
}
