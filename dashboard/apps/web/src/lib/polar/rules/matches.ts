/**
 * The log of what rules matched: when, who, where and what was done. Only the
 * kind of thing matched and a masked sample are kept, never the thing.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { randomUUID } from "node:crypto";
import type { Scope } from "@/lib/polar/rules/store";
import type { Phase } from "@/lib/polar/rules/schema";
import type { Matched } from "@/lib/polar/rules/engine";
import { getSetting, setSetting } from "@/lib/setting-store";
import { rulesDb, type MatchRow } from "@/lib/polar/rules/db";

export const RETENTION_KEY = "polar.rules.retentionDays";
export const RETENTION_DEFAULT = 90;
export const retentionSchema = z.number().int().min(1).max(3650);

const PAGE = 50;
const SWEEP_EVERY_MS = 3_600_000;
let sweptAt = 0;

export async function retentionDays(): Promise<number> {
    const stored = retentionSchema.safeParse(Number(await getSetting(RETENTION_KEY)));
    return stored.success ? stored.data : RETENTION_DEFAULT;
}

export async function setRetentionDays(days: number): Promise<void> {
    await setSetting(RETENTION_KEY, String(retentionSchema.parse(days)));
    sweptAt = 0;
}

async function sweep(now: number): Promise<void> {
    if (now - sweptAt < SWEEP_EVERY_MS) return;
    sweptAt = now;
    const before = new Date(now - (await retentionDays()) * 86_400_000);
    await rulesDb().polarRuleMatch.deleteMany({ where: { at: { lt: before } } });
    await rulesDb().polarRuleGrant.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
}

export interface MatchContext {
    userId: string | null;
    phase: Phase;
    surface: string;
    provider: string;
    model: string;
}

/** Writes the matches off the call's path; a log that cannot be written never
 *  stops or slows a call. */
export function noteMatches(matched: readonly Matched[], context: MatchContext): void {
    if (!matched.length) return;
    const data = matched.map((entry) => ({
        id: randomUUID(),
        ruleId: entry.rule.id,
        ruleName: entry.rule.name,
        level: entry.rule.level,
        ownerId: entry.rule.ownerId,
        userId: context.userId,
        phase: context.phase,
        action: entry.rule.definition.action,
        surface: context.surface,
        provider: context.provider,
        model: context.model,
        kind: entry.kind,
        sample: entry.sample,
        watching: entry.watching
    }));
    void (async () => {
        await rulesDb().polarRuleMatch.createMany({ data });
        await sweep(Date.now());
    })().catch((error: unknown) => {
        console.warn(
            "polar rules: could not log a match",
            error instanceof Error ? error.message : error
        );
    });
}

export const matchFilterSchema = z.object({
    ruleId: z.string().uuid().optional(),
    action: z.string().max(20).optional(),
    phase: z.string().max(20).optional(),
    watching: z.boolean().optional(),
    /** The last row of the page before. */
    cursor: z.string().uuid().optional()
});
export type MatchFilter = z.infer<typeof matchFilterSchema>;

export interface MatchView extends Omit<MatchRow, "at" | "userId" | "ownerId" | "level"> {
    at: string;
    person: string;
}

/** One page of a list's matches, newest first. */
export async function listMatches(
    scope: Scope,
    filter: MatchFilter
): Promise<{ rows: MatchView[]; next: string | null }> {
    const { cursor, ...where } = filter;
    const rows = await rulesDb().polarRuleMatch.findMany({
        where: { ...scope, ...where },
        orderBy: [{ at: "desc" }, { id: "desc" }],
        take: PAGE + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {})
    });
    const page = rows.slice(0, PAGE);
    const ids = [...new Set(page.flatMap((row) => row.userId ?? []))];
    const people = await prisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true }
    });
    const names = new Map(people.map((person) => [person.id, person.name]));
    return {
        rows: page.map(({ at, userId, ownerId: _owner, level: _level, ...row }) => ({
            ...row,
            at: at.toISOString(),
            person: names.get(userId ?? "") ?? ""
        })),
        next: rows.length > PAGE ? page.at(-1)!.id : null
    };
}

/** How often each rule of a list matched in the last week. */
export async function matchCounts(scope: Scope): Promise<Record<string, number>> {
    const rows = await rulesDb().polarRuleMatch.groupBy({
        by: ["ruleId"],
        where: { ...scope, at: { gte: new Date(Date.now() - 7 * 86_400_000) } },
        _count: { _all: true }
    });
    return Object.fromEntries(rows.map((row) => [row.ruleId, row._count._all]));
}
