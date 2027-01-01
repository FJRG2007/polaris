/**
 * Named address lists: kept once, pointed at by any number of rules.
 *
 * A list belongs to the account that made it; whoever runs the instance reaches every
 * one, because the instance-wide rules that point at them are shared between operators.
 */

import { prisma } from "@polaris/db";
import type { WafListInput, WafListSummary } from "@/lib/waf-lists-schema";
import { compileIpSet, wafLeaves, type IpSet, type WafCondition } from "@polaris/core";

export interface ListReader {
    readonly id: string;
    readonly operator: boolean;
}

const reach = (reader: ListReader) => (reader.operator ? {} : { ownerId: reader.id });

function strings(json: string): string[] {
    try {
        const parsed: unknown = JSON.parse(json);
        return Array.isArray(parsed) ? parsed.filter((each): each is string => typeof each === "string") : [];
    } catch {
        return [];
    }
}

/** The list ids a set of rules points at. */
export function listsNamed(rules: readonly { readonly conditions: readonly WafCondition[] }[]): Set<string> {
    return new Set(
        rules.flatMap((rule) =>
            wafLeaves(rule.conditions).flatMap((test) => (test.field === "ip_list" ? test.values : []))
        )
    );
}

/** For each list, how many scopes hold a rule that points at it. */
async function usage(ids: readonly string[]): Promise<Map<string, number>> {
    const holds = { contains: '"field":"ip_list"' };
    const rows = await prisma.wafRule.findMany({
        where: { OR: [{ rules: holds }, { frameRules: holds }] },
        select: { rules: true, frameRules: true }
    });
    return new Map(
        ids.map((id) => [id, rows.filter((row) => row.rules.includes(id) || row.frameRules.includes(id)).length])
    );
}

export async function wafLists(reader: ListReader): Promise<WafListSummary[]> {
    const rows = await prisma.wafIpList.findMany({
        where: reach(reader),
        orderBy: { name: "asc" },
        select: { id: true, name: true, entries: true, updatedAt: true }
    });
    const used = await usage(rows.map((row) => row.id));
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        count: strings(row.entries).length,
        usedBy: used.get(row.id) ?? 0,
        updatedAt: row.updatedAt.toISOString()
    }));
}

/** Only the names, for a rule that has to say which list it means. */
export function wafListNames(reader: ListReader): Promise<{ id: string; name: string }[]> {
    return prisma.wafIpList.findMany({
        where: reach(reader),
        orderBy: { name: "asc" },
        select: { id: true, name: true }
    });
}

export async function wafListEntries(reader: ListReader, id: string): Promise<string[] | null> {
    const row = await prisma.wafIpList.findFirst({ where: { ...reach(reader), id }, select: { entries: true } });
    return row ? strings(row.entries) : null;
}

export type SaveListOutcome = { readonly id: string } | { readonly refused: "name-taken" | "gone" };

export async function saveWafList(reader: ListReader, input: WafListInput): Promise<SaveListOutcome> {
    const data = { name: input.name, entries: JSON.stringify([...new Set(input.entries)]) };
    try {
        if (!input.id) {
            const made = await prisma.wafIpList.create({ data: { ...data, ownerId: reader.id }, select: { id: true } });
            return { id: made.id };
        }
        const { count } = await prisma.wafIpList.updateMany({ where: { ...reach(reader), id: input.id }, data });
        return count === 0 ? { refused: "gone" } : { id: input.id };
    } catch (caught) {
        if ((caught as { code?: unknown } | null)?.code === "P2002") return { refused: "name-taken" };
        throw caught;
    }
}

/** Refused while a rule points at it: the rule would stop matching without a word. */
export async function deleteWafList(reader: ListReader, id: string): Promise<"deleted" | "used" | "gone"> {
    if (((await usage([id])).get(id) ?? 0) > 0) return "used";
    const { count } = await prisma.wafIpList.deleteMany({ where: { ...reach(reader), id } });
    return count === 0 ? "gone" : "deleted";
}

/** Whether every list these rules point at is one the reader may use, leaving alone the
 *  ones the scope already pointed at. */
export async function listsWithinReach(
    reader: ListReader,
    sent: ReadonlySet<string>,
    kept: ReadonlySet<string>
): Promise<boolean> {
    const fresh = [...sent].filter((id) => !kept.has(id));
    if (fresh.length === 0) return true;
    const known = new Set((await wafListNames(reader)).map((list) => list.id));
    return fresh.every((id) => known.has(id));
}

/** The named lists, ready to be asked. */
export async function compiledLists(ids: ReadonlySet<string>): Promise<Map<string, IpSet>> {
    if (ids.size === 0) return new Map();
    const rows = await prisma.wafIpList.findMany({
        where: { id: { in: [...ids] } },
        select: { id: true, entries: true }
    });
    return new Map(rows.map((row) => [row.id, compileIpSet(strings(row.entries))]));
}
