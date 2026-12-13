import { prisma } from "@polaris/db";
import { DEVICE_FORGET_MS, FLAG_MS } from "@polaris/core";

const PRUNE_BATCH = 500;

/**
 * Forget devices nobody has signed in from for `DEVICE_FORGET_MS`, unless one
 * is still inside its flag. A pass removes at most one batch and says whether
 * more are due.
 */
export async function pruneRiskDevices(
    now: Date = new Date()
): Promise<{ removed: number; more: boolean }> {
    const forgotten = {
        lastSeenAt: { lt: new Date(now.getTime() - DEVICE_FORGET_MS) },
        OR: [{ flaggedAt: null }, { flaggedAt: { lt: new Date(now.getTime() - FLAG_MS) } }]
    };
    const due = await prisma.riskDevice.findMany({
        where: forgotten,
        orderBy: { lastSeenAt: "asc" },
        take: PRUNE_BATCH,
        select: { id: true }
    });
    if (due.length === 0) return { removed: 0, more: false };
    const { count } = await prisma.riskDevice.deleteMany({
        where: { id: { in: due.map((row) => row.id) }, ...forgotten }
    });
    return { removed: count, more: due.length === PRUNE_BATCH };
}
