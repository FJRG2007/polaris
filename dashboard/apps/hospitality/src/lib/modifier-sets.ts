/**
 * The shared option groups ("Burger extras", "Sauces") products use by id
 * instead of copying them (model/modifiers `withShared`), read for the
 * server's own pricing and stock.
 */

import { z } from "zod";
import { prisma } from "./catalog-owner";
import { modifierGroupSchema } from "../model/schemas";

/** The shared option groups (HospitalityModifierSet) of `ids`, in one query; unreadable groups read as none. */
export async function sharedGroups(ids: readonly string[]): Promise<Array<{ id: string; groups: z.infer<typeof modifierGroupSchema>[] }>> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return [];
    const rows = await prisma.hospitalityModifierSet.findMany({ where: { id: { in: unique } }, select: { id: true, groups: true } });
    return rows.map((r) => {
        const parsed = z.array(modifierGroupSchema).safeParse(r.groups);
        return { id: r.id, groups: parsed.success ? parsed.data : [] };
    });
}
