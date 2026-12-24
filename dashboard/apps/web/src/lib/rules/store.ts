/**
 * A repository's rules as they are stored. The caller has already established
 * whose repository it is.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { parseRules, type Rule } from "@polaris/core";

/** The stored list, and whether it could be read: a broken one fails every
 *  check until it is saved again. */
export async function readStoredRules(repoId: string): Promise<{ rules: Rule[]; broken: boolean }> {
    const row = await prisma.agentRepo.findUnique({ where: { id: repoId }, select: { rules: true } });
    try {
        return { rules: parseRules(row?.rules), broken: false };
    } catch {
        return { rules: [], broken: true };
    }
}

/** Emptied stays `[]` rather than null, so a required check keeps being posted. */
export async function writeStoredRules(repoId: string, rules: readonly Rule[]): Promise<void> {
    await prisma.agentRepo.update({ where: { id: repoId }, data: { rules: JSON.stringify(rules) } });
}
