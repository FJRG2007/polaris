/** The unread count for a surface that has no feed of its own: the deck, the TV. */

import { stackNotices } from "./stacks";
import { prisma, type Prisma } from "@polaris/db";

/** Past this many a badge reads the same. */
const COUNTED = 500;

export async function countUnreadNotices(userId: string, where: Prisma.NotificationWhereInput = {}): Promise<number> {
    const rows = await prisma.notification.findMany({
        where: { ...where, userId, readAt: null },
        orderBy: { createdAt: "desc" },
        take: COUNTED,
        select: { id: true, type: true, title: true, createdAt: true, actionRequired: true }
    });
    return stackNotices(rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }))).length;
}
