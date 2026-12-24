/**
 * Visitors somebody unified by hand, and undoing it.
 *
 * Two rows that are really one person - a phone and a laptop that never signed in -
 * are merged into the one the reader keeps: the other's browsers, visits and site id
 * move over, so a later visit from any of them lands on the kept one. Each merge is
 * logged with what both looked like, which is what an unmerge restores.
 *
 * Each visit remembers the visitor it was first filed under (`originVisitorId`,
 * filled in the first time a merge touches it), so an unmerge hands back exactly the
 * visits that came from the dropped visitor - and from anybody merged into it before -
 * and leaves the kept one's own alone. Every statement is one set-based update on an
 * indexed column, whatever the number of visits.
 */

import { z } from "zod";
import { prisma, Prisma } from "@polaris/db";
import { forgetRecentVisitors, mergeTraits, readTraits } from "@/lib/analytics-visitors";

/** Visitors merged in one request. A bound on the request, not on what is kept. */
export const MERGE_MAX = 50;

const fieldsSchema = z.object({
    distinctId: z.string().nullable(),
    email: z.string().nullable(),
    traits: z.string(),
    visitorKey: z.string().nullable(),
    country: z.string().nullable(),
    firstSeen: z.number(),
    lastSeen: z.number()
});
export type MergeFields = z.infer<typeof fieldsSchema>;

const snapshotSchema = z.object({
    dropped: fieldsSchema,
    keys: z.array(z.string()),
    keptBefore: fieldsSchema,
    keptAfter: fieldsSchema
});

type VisitorRow = {
    distinctId: string | null;
    email: string | null;
    traits: string;
    visitorKey: string | null;
    country: string | null;
    firstSeen: Date;
    lastSeen: Date;
};

function fieldsOf(row: VisitorRow): MergeFields {
    return {
        distinctId: row.distinctId,
        email: row.email,
        traits: row.traits,
        visitorKey: row.visitorKey,
        country: row.country,
        firstSeen: row.firstSeen.getTime(),
        lastSeen: row.lastSeen.getTime()
    };
}

/** What the kept visitor is after taking the dropped one in. The kept one's own words win. */
export function mergedFields(kept: MergeFields, dropped: MergeFields): MergeFields {
    const traits = mergeTraits(readTraits(dropped.traits), readTraits(kept.traits));
    return {
        ...kept,
        traits: JSON.stringify(traits),
        email: kept.email ?? dropped.email,
        visitorKey: kept.visitorKey ?? dropped.visitorKey,
        country: kept.country ?? dropped.country,
        firstSeen: Math.min(kept.firstSeen, dropped.firstSeen),
        lastSeen: Math.max(kept.lastSeen, dropped.lastSeen)
    };
}

export type MergeRefusal = "same" | "missing" | "tooMany" | "none";

export async function mergeVisitors(
    siteId: string,
    keptId: string,
    droppedIds: readonly string[],
    actorId: string | null
): Promise<{ merged: number } | { refused: MergeRefusal }> {
    const wanted = [...new Set(droppedIds)];
    if (wanted.includes(keptId)) return { refused: "same" };
    if (wanted.length === 0) return { refused: "none" };
    if (wanted.length > MERGE_MAX) return { refused: "tooMany" };
    const found = await prisma.analyticsVisitor.findMany({ where: { siteId, id: { in: [keptId, ...wanted] } }, select: { id: true } });
    if (found.length !== wanted.length + 1) return { refused: "missing" };

    for (const droppedId of wanted) await mergeOne(siteId, keptId, droppedId, actorId);
    forgetRecentVisitors();
    return { merged: wanted.length };
}

async function mergeOne(siteId: string, keptId: string, droppedId: string, actorId: string | null): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const [kept, dropped] = await Promise.all([
            tx.analyticsVisitor.findFirst({ where: { id: keptId, siteId } }),
            tx.analyticsVisitor.findFirst({ where: { id: droppedId, siteId } })
        ]);
        // Gone since the check: another merge got there first, and there is nothing left to do.
        if (!kept || !dropped) return;
        const keys = await tx.analyticsVisitorKey.findMany({ where: { siteId, visitorId: droppedId }, select: { visitorKey: true } });
        const before = fieldsOf(kept);
        const after = mergedFields(before, fieldsOf(dropped));

        // Visits not yet tagged are filed where they are now, so an unmerge can tell them apart.
        await tx.$executeRaw(Prisma.sql`
            UPDATE "AnalyticsSession" SET "originVisitorId" = "visitorId"
            WHERE "siteId" = ${siteId}::uuid AND "visitorId" IN (${keptId}::uuid, ${droppedId}::uuid) AND "originVisitorId" IS NULL`);
        await tx.analyticsVisitorKey.updateMany({ where: { siteId, visitorId: droppedId }, data: { visitorId: keptId } });
        await tx.analyticsSession.updateMany({ where: { siteId, visitorId: droppedId }, data: { visitorId: keptId } });
        await tx.analyticsVisitorMerge.create({
            data: {
                siteId,
                keptId,
                droppedId,
                droppedDistinctId: dropped.distinctId,
                createdBy: actorId,
                snapshot: JSON.stringify({ dropped: fieldsOf(dropped), keys: keys.map((key) => key.visitorKey), keptBefore: before, keptAfter: after })
            }
        });
        await tx.analyticsVisitor.delete({ where: { id: droppedId } });
        await tx.analyticsVisitor.update({
            where: { id: keptId },
            data: {
                traits: after.traits,
                email: after.email,
                visitorKey: after.visitorKey,
                country: after.country,
                firstSeen: new Date(after.firstSeen),
                lastSeen: new Date(after.lastSeen)
            }
        });
    });
}

/** The kept visitor a site id was merged into, or null when it was not. */
export async function mergedInto(siteId: string, distinctId: string): Promise<{ id: string } | null> {
    const merge = await prisma.analyticsVisitorMerge.findFirst({
        where: { siteId, droppedDistinctId: distinctId, undoneAt: null },
        orderBy: { createdAt: "desc" },
        select: { keptId: true }
    });
    if (!merge) return null;
    return prisma.analyticsVisitor.findFirst({ where: { id: merge.keptId, siteId }, select: { id: true } });
}

export interface MergeEntry {
    readonly id: string;
    /** What to call the visitor that was merged in: its site id, its email, or its short id. */
    readonly label: string;
    readonly at: string;
    readonly keys: number;
}

function safeJson(raw: string): unknown {
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

/** The merges into one visitor that can still be undone, newest first. */
export async function listMerges(siteId: string, keptId: string): Promise<MergeEntry[]> {
    const rows = await prisma.analyticsVisitorMerge.findMany({
        where: { siteId, keptId, undoneAt: null },
        orderBy: { createdAt: "desc" },
        take: 100
    });
    return rows.map((row) => {
        const parsed = snapshotSchema.safeParse(safeJson(row.snapshot));
        const dropped = parsed.success ? parsed.data.dropped : null;
        return {
            id: row.id,
            label: dropped?.distinctId ?? dropped?.email ?? row.droppedId.slice(0, 8),
            at: row.createdAt.toISOString(),
            keys: parsed.success ? parsed.data.keys.length : 0
        };
    });
}

export type UnmergeRefusal = "missing" | "later" | "gone" | "unreadable";

/** The visitor merged away, and everybody merged into it before, still merged. */
async function originsOf(siteId: string, droppedId: string): Promise<string[]> {
    const origins = new Set<string>([droppedId]);
    for (let round = 0; round < 50; round += 1) {
        const inner = await prisma.analyticsVisitorMerge.findMany({
            where: { siteId, keptId: { in: [...origins] }, undoneAt: null },
            select: { droppedId: true }
        });
        const grown = inner.filter((row) => !origins.has(row.droppedId));
        if (grown.length === 0) break;
        for (const row of grown) origins.add(row.droppedId);
    }
    return [...origins];
}

/**
 * Undo one merge: the dropped visitor comes back with the browsers and visits that
 * were its own. Refused while the kept visitor was itself merged away later - that
 * one is undone first - or has been removed since.
 */
export async function unmergeVisitors(siteId: string, mergeId: string): Promise<{ visitorId: string } | { refused: UnmergeRefusal }> {
    const merge = await prisma.analyticsVisitorMerge.findFirst({ where: { id: mergeId, siteId, undoneAt: null } });
    if (!merge) return { refused: "missing" };
    const parsed = snapshotSchema.safeParse(safeJson(merge.snapshot));
    if (!parsed.success) return { refused: "unreadable" };
    const snapshot = parsed.data;

    const later = await prisma.analyticsVisitorMerge.findFirst({ where: { siteId, droppedId: merge.keptId, undoneAt: null }, select: { id: true } });
    if (later) return { refused: "later" };
    const kept = await prisma.analyticsVisitor.findFirst({ where: { id: merge.keptId, siteId } });
    if (!kept) return { refused: "gone" };

    const origins = await originsOf(siteId, merge.droppedId);
    const dropped = snapshot.dropped;
    // A site id taken by somebody else since is not given back: two rows cannot share one.
    const taken = dropped.distinctId
        ? await prisma.analyticsVisitor.findUnique({ where: { siteId_distinctId: { siteId, distinctId: dropped.distinctId } }, select: { id: true } })
        : null;
    const current = fieldsOf(kept);

    await prisma.$transaction(async (tx) => {
        await tx.analyticsVisitor.create({
            data: {
                id: merge.droppedId,
                siteId,
                distinctId: taken ? null : dropped.distinctId,
                email: dropped.email,
                traits: dropped.traits,
                visitorKey: dropped.visitorKey,
                country: dropped.country,
                firstSeen: new Date(dropped.firstSeen),
                lastSeen: new Date(dropped.lastSeen)
            }
        });
        if (snapshot.keys.length) {
            await tx.analyticsVisitorKey.updateMany({
                where: { siteId, visitorId: merge.keptId, visitorKey: { in: snapshot.keys } },
                data: { visitorId: merge.droppedId }
            });
        }
        await tx.analyticsSession.updateMany({
            where: { siteId, visitorId: merge.keptId, originVisitorId: { in: origins } },
            data: { visitorId: merge.droppedId }
        });
        // Each thing the merge changed goes back unless somebody changed it again since.
        const { keptAfter: after, keptBefore: before } = snapshot;
        await tx.analyticsVisitor.update({
            where: { id: merge.keptId },
            data: {
                ...(current.traits === after.traits ? { traits: before.traits } : {}),
                ...(current.email === after.email ? { email: before.email } : {}),
                ...(current.visitorKey === after.visitorKey ? { visitorKey: before.visitorKey } : {}),
                ...(current.country === after.country ? { country: before.country } : {}),
                ...(current.firstSeen === after.firstSeen ? { firstSeen: new Date(before.firstSeen) } : {})
            }
        });
        await tx.analyticsVisitorMerge.update({ where: { id: merge.id }, data: { undoneAt: new Date() } });
    });
    forgetRecentVisitors();
    return { visitorId: merge.droppedId };
}
