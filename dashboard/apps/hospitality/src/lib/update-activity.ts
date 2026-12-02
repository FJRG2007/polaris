/**
 * What an update's timing needs to know about a venue: whether it is in service
 * right now, and when it has been, so a restart neither cuts an order mid-way
 * nor lands in the busiest hour (`lib/update-busy.ts`, `lib/update-changelog.ts`
 * in the dashboard ask this through the extension).
 *
 * Each read is bounded and picks one column through the index on `createdAt`.
 */

import { prisma } from "@polaris/db";

/** An order line or a payment this recent means the venue is in service. */
export const SERVICE_WINDOW_MS = 10 * 60_000;

/** Whether any venue took an order line or a payment in the last ten minutes. */
export async function busyNow(now: Date): Promise<boolean> {
    const since = new Date(now.getTime() - SERVICE_WINDOW_MS);
    const [line, payment] = await Promise.all([
        prisma.hospitalityOrderLine.findFirst({ where: { createdAt: { gte: since } }, select: { id: true } }),
        prisma.hospitalityPayment.findFirst({ where: { createdAt: { gte: since } }, select: { id: true } })
    ]);
    return Boolean(line || payment);
}

/** When order lines and payments were taken since `since`, newest first, at most `limit` of each. */
export async function activitySamples(since: Date, limit: number): Promise<Date[]> {
    const [lines, payments] = await Promise.all([
        prisma.hospitalityOrderLine.findMany({
            where: { createdAt: { gte: since } },
            select: { createdAt: true },
            orderBy: { createdAt: "desc" },
            take: limit
        }),
        prisma.hospitalityPayment.findMany({
            where: { createdAt: { gte: since } },
            select: { createdAt: true },
            orderBy: { createdAt: "desc" },
            take: limit
        })
    ]);
    return [...lines.map((row) => row.createdAt), ...payments.map((row) => row.createdAt)];
}
