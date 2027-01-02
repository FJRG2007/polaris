/**
 * A message with an id of its own is sent once: the id is claimed before the
 * send, and asking again with it answers without sending.
 */

import { prisma } from "@polaris/db";

/** How long a send may take before an unfinished claim means nobody knows. */
const IN_FLIGHT_MS = 2 * 60_000;
const KEPT_DAYS = 30;

/** What `sendOnce` found when it did not send: already gone, on its way, or unknown. */
export type Claimed = "sent" | "busy" | "unsure";

export async function sendOnce<T extends { error?: string }>(
    userId: string,
    key: string,
    send: () => Promise<T>
): Promise<{ sent: T } | { claimed: Claimed }> {
    const cutoff = new Date(Date.now() - KEPT_DAYS * 24 * 3_600_000);
    await prisma.$executeRaw`DELETE FROM "PolarSentKey" WHERE "userId" = ${userId}::uuid AND "createdAt" < ${cutoff}`;
    const added =
        await prisma.$executeRaw`INSERT INTO "PolarSentKey" ("userId", "key") VALUES (${userId}::uuid, ${key}::uuid) ON CONFLICT DO NOTHING`;
    if (added === 0) {
        const [row] = await prisma.$queryRaw<
            { done: boolean; age: number }[]
        >`SELECT "done", (extract(epoch FROM now() - "createdAt") * 1000)::float8 AS "age" FROM "PolarSentKey" WHERE "userId" = ${userId}::uuid AND "key" = ${key}::uuid`;
        if (row?.done) return { claimed: "sent" };
        return { claimed: !row || row.age < IN_FLIGHT_MS ? "busy" : "unsure" };
    }
    const release = () =>
        prisma.$executeRaw`DELETE FROM "PolarSentKey" WHERE "userId" = ${userId}::uuid AND "key" = ${key}::uuid`;
    let result: T;
    try {
        result = await send();
    } catch (error) {
        await release();
        throw error;
    }
    if (result.error) await release();
    else
        await prisma.$executeRaw`UPDATE "PolarSentKey" SET "done" = true WHERE "userId" = ${userId}::uuid AND "key" = ${key}::uuid`;
    return { sent: result };
}
