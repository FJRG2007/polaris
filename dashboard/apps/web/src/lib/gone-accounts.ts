/**
 * Accounts that were deleted, for as long as a sign-in of theirs could still be shown to
 * a service's guard. The guards check sign-ins on their own, and a deleted account leaves
 * no row to say that its sign-ins are over.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { EDGE_TOKEN_AWAY_SECONDS } from "@polaris/core/waf";

const SCOPE = "edge-gone";

export async function rememberGone(userId: string): Promise<void> {
    const key = `${SCOPE}.${userId}`;
    const value = String(Date.now());
    await prisma.setting.upsert({
        where: { key },
        create: { key, value, scope: SCOPE },
        update: { value }
    });
}

/** Each with when it went, in epoch ms. Forgets the ones no sign-in can outlast. */
export async function goneAccounts(now: number): Promise<[string, number][]> {
    const rows = await prisma.setting.findMany({
        where: { scope: SCOPE },
        select: { key: true, value: true }
    });
    const since = now - EDGE_TOKEN_AWAY_SECONDS * 1000;
    const over = rows.filter((row) => Number(row.value) < since).map((row) => row.key);
    if (over.length > 0) await prisma.setting.deleteMany({ where: { key: { in: over } } });
    return rows
        .filter((row) => Number(row.value) >= since)
        .map((row) => [row.key.slice(SCOPE.length + 1), Number(row.value)]);
}
