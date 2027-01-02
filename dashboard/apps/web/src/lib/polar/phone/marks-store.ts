/** A person's marks in the database. Server-only; every query is by their own id. */

import { prisma } from "@polaris/db";
import { MARKS_READ, isEmptyMark, type ItemMark, type MarkKind } from "@/lib/polar/phone/marks";

interface MarkRow {
    kind: string;
    itemId: string;
    unread: boolean;
    snoozedUntil: Date | null;
    asideAt: Date | null;
}

// The one place the model is typed by hand: drop this once the client is generated with it.
function table() {
    return (
        prisma as unknown as {
            polarItemMark: {
                findMany(args: object): Promise<MarkRow[]>;
                upsert(args: object): Promise<unknown>;
                deleteMany(args: object): Promise<unknown>;
            };
        }
    ).polarItemMark;
}

export async function readMarks(userId: string): Promise<ItemMark[]> {
    const rows = await table().findMany({
        where: { userId },
        orderBy: { updatedAt: "desc" },
        take: MARKS_READ,
        select: { kind: true, itemId: true, unread: true, snoozedUntil: true, asideAt: true }
    });
    return rows.map((row) => ({
        kind: row.kind as MarkKind,
        id: row.itemId,
        unread: row.unread,
        snoozedUntil: row.snoozedUntil?.toISOString() ?? null,
        asideAt: row.asideAt?.toISOString() ?? null
    }));
}

export async function writeMarks(userId: string, marks: readonly ItemMark[]): Promise<void> {
    const empty = marks.filter(isEmptyMark);
    if (empty.length > 0)
        await table().deleteMany({
            where: { userId, OR: empty.map((mark) => ({ kind: mark.kind, itemId: mark.id })) }
        });
    for (const mark of marks) {
        if (isEmptyMark(mark)) continue;
        const key = { userId, kind: mark.kind, itemId: mark.id };
        const data = {
            unread: mark.unread,
            snoozedUntil: mark.snoozedUntil ? new Date(mark.snoozedUntil) : null,
            asideAt: mark.asideAt ? new Date(mark.asideAt) : null
        };
        await table().upsert({
            where: { userId_kind_itemId: key },
            create: { ...key, ...data },
            update: data
        });
    }
}
