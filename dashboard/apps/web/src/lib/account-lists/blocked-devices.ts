/**
 * The devices this account blocked, a page at a time: searched by the name the
 * device had and its system, and cut by system. Newest first, as the card has
 * always listed them, on the `(userId, createdAt, id)` index.
 */

import type { z } from "zod";
import { prisma, type Prisma } from "@polaris/db";
import type { BlockedDeviceView } from "@/lib/device-sessions/device-block";
import { before, decodeCursor, pageOf, pageSize, type Page } from "@/lib/pagination/cursor";
import { ACCOUNT_PAGE, like } from "./list-query";
import { PLATFORM_OS_NAME, type blockedDeviceListSchema } from "./filters";

/** The conditions for one request, the owner's id first. */
export function blockedDeviceListWhere(
    userId: string,
    params: z.output<typeof blockedDeviceListSchema>
): Prisma.BlockedDeviceWhereInput[] {
    const where: Prisma.BlockedDeviceWhereInput[] = [{ userId }];
    if (params.filter.platform !== "all")
        where.push({ os: PLATFORM_OS_NAME[params.filter.platform] });
    if (params.query) {
        const contains = like(params.query);
        where.push({ OR: [{ label: contains }, { os: contains }] });
    }
    return where;
}

/** One page of the reader's own blocked devices under a search and its cut. */
export async function blockedDevicesPage(
    userId: string,
    params: z.output<typeof blockedDeviceListSchema>,
    cursor: string | null,
    limit?: number
): Promise<Page<BlockedDeviceView>> {
    const size = pageSize(limit, ACCOUNT_PAGE);
    const where = blockedDeviceListWhere(userId, params);
    const keyset = decodeCursor(cursor);
    if (keyset) where.push(before("createdAt", keyset) as Prisma.BlockedDeviceWhereInput);
    const rows = await prisma.blockedDevice.findMany({
        where: { AND: where },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: size + 1,
        select: { id: true, label: true, os: true, createdAt: true }
    });
    const page = pageOf(rows, size, (row) => ({ at: row.createdAt, id: row.id }));
    return {
        next: page.next,
        items: page.items.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }))
    };
}
