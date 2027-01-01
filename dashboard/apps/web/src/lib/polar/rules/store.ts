/**
 * The rules as stored, cached in each process.
 *
 * One revision number moves with every change. Each call reads that one row and
 * reloads only when it moved, so a change applies at once on every process. A
 * read that fails throws: nothing is sent while the rules are unknown.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { randomUUID } from "node:crypto";
import { unavailable } from "@/lib/polar/rules/errors";
import type { Subject } from "@/lib/polar/rules/engine";
import { rulesDb, type RuleRow, type RulesDb, type VersionRow } from "@/lib/polar/rules/db";
import { definitionSchema, RULES_MOST, type Level, type Mode, type Rule, type RuleInput } from "@/lib/polar/rules/schema";

let cache: { revision: number; rules: Rule[] } | null = null;

export function forgetRules(): void {
    cache = null;
}

const RULE_COLUMNS = {
    id: true,
    level: true,
    ownerId: true,
    position: true,
    name: true,
    mode: true,
    definition: true,
    version: true,
    deletedAt: true
};

function toRule(row: RuleRow): Rule | null {
    const definition = definitionSchema.safeParse(row.definition);
    if (!definition.success) return null;
    return {
        id: row.id,
        level: row.level as Level,
        ownerId: row.ownerId,
        position: row.position,
        version: row.version,
        name: row.name,
        mode: row.mode as Mode,
        definition: definition.data
    };
}

/** Every rule that is on or watching. */
export async function activeRules(): Promise<Rule[]> {
    try {
        const db = rulesDb();
        const state = await db.polarRuleState.findUnique({ where: { id: 1 } });
        const revision = state?.revision ?? 0;
        if (cache && cache.revision === revision) return cache.rules;
        const rows = await db.polarRule.findMany({
            where: { deletedAt: null, mode: { not: "off" } },
            select: RULE_COLUMNS
        });
        const rules: Rule[] = [];
        for (const row of rows) {
            const rule = toRule(row);
            // A rule that no longer reads cannot be enforced, so it closes.
            if (!rule) throw new Error(`rule ${row.id} does not parse`);
            rules.push(rule);
        }
        cache = { revision, rules };
        return rules;
    } catch (error) {
        console.error("polar rules: could not read", error instanceof Error ? error.message : error);
        throw unavailable();
    }
}

/** Who a call is for, as the rules see them. Read only when a rule needs it. */
export async function subjectOfCall(
    rules: readonly Rule[],
    userId: string | null,
    apiKeyId: string | null,
    agentId: string | null
): Promise<Subject> {
    const needs = rules.some((rule) => rule.level === "org" || rule.definition.who.teams.length > 0);
    return subjectWith(needs, userId, apiKeyId, agentId);
}

/** The same, for a caller that knows itself whether the groups matter. */
export async function subjectWith(
    needs: boolean,
    userId: string | null,
    apiKeyId: string | null,
    agentId: string | null
): Promise<Subject> {
    const none: Subject = { userId, apiKeyId, agentId, orgIds: [], teamIds: [] };
    if (!userId || !needs) return none;
    try {
        const [memberships, owned, teams] = await Promise.all([
            prisma.organizationMember.findMany({ where: { userId }, select: { orgId: true } }),
            prisma.organization.findMany({ where: { ownerId: userId }, select: { id: true } }),
            prisma.teamMember.findMany({ where: { userId }, select: { teamId: true } })
        ]);
        return {
            ...none,
            orgIds: [...new Set([...memberships.map((row) => row.orgId), ...owned.map((row) => row.id)])],
            teamIds: teams.map((row) => row.teamId)
        };
    } catch (error) {
        console.error("polar rules: could not read the caller", error instanceof Error ? error.message : error);
        throw unavailable();
    }
}

export interface Scope {
    level: Level;
    ownerId: string;
}

export interface Editor {
    id: string;
}

/** A list's rules, including the ones switched off, in order. */
export async function listRules(scope: Scope): Promise<Rule[]> {
    const rows = await rulesDb().polarRule.findMany({
        where: { ...scope, deletedAt: null },
        orderBy: [{ position: "asc" }, { id: "asc" }],
        select: RULE_COLUMNS,
        take: RULES_MOST
    });
    return rows.flatMap((row) => toRule(row) ?? []);
}

async function bump(tx: RulesDb): Promise<void> {
    await tx.polarRuleState.upsert({
        where: { id: 1 },
        create: { id: 1, revision: 1 },
        update: { revision: { increment: 1 } }
    });
}

async function record(tx: RulesDb, row: RuleRow, change: string, editor: Editor): Promise<void> {
    await tx.polarRuleVersion.create({
        data: {
            id: randomUUID(),
            ruleId: row.id,
            version: row.version,
            change,
            name: row.name,
            mode: row.mode,
            definition: row.definition as object,
            changedById: editor.id
        }
    });
}

/** The rule in this list, or null: a rule of another list is not found. */
async function owned(db: RulesDb, scope: Scope, id: string): Promise<RuleRow | null> {
    return db.polarRule.findFirst({ where: { id, ...scope }, select: RULE_COLUMNS });
}

export async function createRule(scope: Scope, input: RuleInput, editor: Editor): Promise<string | "full"> {
    const id = randomUUID();
    const result = await rulesDb().$transaction(async (tx) => {
        const count = await tx.polarRule.count({ where: { ...scope, deletedAt: null } });
        if (count >= RULES_MOST) return "full" as const;
        const last = await tx.polarRule.findFirst({
            where: { ...scope, deletedAt: null },
            orderBy: { position: "desc" },
            select: RULE_COLUMNS
        });
        const row = await tx.polarRule.create({
            data: {
                id,
                ...scope,
                position: (last?.position ?? 0) + 1,
                name: input.name,
                mode: input.mode,
                definition: input.definition,
                version: 1
            }
        });
        await record(tx, row, "create", editor);
        await bump(tx);
        return id;
    });
    forgetRules();
    return result;
}

/** Saves over the version the editor read; "stale" when somebody saved since. */
export async function updateRule(
    scope: Scope,
    id: string,
    version: number,
    input: RuleInput,
    editor: Editor
): Promise<"ok" | "stale" | "missing"> {
    const result = await rulesDb().$transaction(async (tx) => {
        const current = await owned(tx, scope, id);
        if (!current || current.deletedAt) return "missing" as const;
        if (current.version !== version) return "stale" as const;
        const row = await tx.polarRule.update({
            where: { id, version },
            data: { name: input.name, mode: input.mode, definition: input.definition, version: version + 1 }
        });
        await record(tx, row, "update", editor);
        await bump(tx);
        return "ok" as const;
    });
    forgetRules();
    return result;
}

export async function removeRule(scope: Scope, id: string, editor: Editor): Promise<boolean> {
    const result = await rulesDb().$transaction(async (tx) => {
        const current = await owned(tx, scope, id);
        if (!current || current.deletedAt) return false;
        const row = await tx.polarRule.update({
            where: { id },
            data: { deletedAt: new Date(), version: current.version + 1 }
        });
        await record(tx, row, "delete", editor);
        await bump(tx);
        return true;
    });
    forgetRules();
    return result;
}

/** The order as dragged. Ids not in the list are ignored. */
export async function reorderRules(scope: Scope, ids: readonly string[]): Promise<void> {
    await rulesDb().$transaction(async (tx) => {
        const rows = await tx.polarRule.findMany({
            where: { ...scope, deletedAt: null },
            orderBy: { position: "asc" },
            select: RULE_COLUMNS
        });
        const rank = new Map(ids.map((id, index) => [id, index]));
        const ordered = [...rows].sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length));
        for (const [index, row] of ordered.entries()) {
            if (row.position !== index + 1) {
                await tx.polarRule.update({ where: { id: row.id }, data: { position: index + 1 } });
            }
        }
        await bump(tx);
    });
    forgetRules();
}

export interface VersionView {
    version: number;
    change: string;
    name: string;
    mode: string;
    changedById: string | null;
    changedBy: string;
    changedAt: string;
}

export async function ruleVersions(scope: Scope, id: string): Promise<VersionView[]> {
    const db = rulesDb();
    if (!(await owned(db, scope, id))) return [];
    const rows: VersionRow[] = await db.polarRuleVersion.findMany({
        where: { ruleId: id },
        orderBy: { version: "desc" },
        take: 50
    });
    const ids = [...new Set(rows.flatMap((row) => row.changedById ?? []))];
    const people = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const names = new Map(people.map((person) => [person.id, person.name]));
    return rows.map((row) => ({
        version: row.version,
        change: row.change,
        name: row.name,
        mode: row.mode,
        changedById: row.changedById,
        changedBy: names.get(row.changedById ?? "") ?? "",
        changedAt: row.changedAt.toISOString()
    }));
}

/** An earlier version made current again, as a new version of its own. A rule
 *  that was deleted comes back. */
export async function restoreVersion(scope: Scope, id: string, version: number, editor: Editor): Promise<boolean> {
    const result = await rulesDb().$transaction(async (tx) => {
        const current = await owned(tx, scope, id);
        const old = await tx.polarRuleVersion.findFirst({ where: { ruleId: id, version } });
        if (!current || !old) return false;
        const row = await tx.polarRule.update({
            where: { id },
            data: {
                name: old.name,
                mode: old.mode,
                definition: old.definition as object,
                deletedAt: null,
                version: current.version + 1
            }
        });
        await record(tx, row, "restore", editor);
        await bump(tx);
        return true;
    });
    forgetRules();
    return result;
}

/** Deleted rules of a list, newest first, to bring back. */
export async function deletedRules(scope: Scope): Promise<Array<{ id: string; name: string; version: number }>> {
    const rows = await rulesDb().polarRule.findMany({
        where: { ...scope, deletedAt: { not: null } },
        orderBy: { deletedAt: "desc" },
        select: RULE_COLUMNS,
        take: 20
    });
    // The version before the deletion is the one restored.
    return rows.map((row) => ({ id: row.id, name: row.name, version: row.version - 1 }));
}
