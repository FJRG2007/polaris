/** One row a person: their board statuses and placements. No row is an empty
 *  board. Server-only. */

import { prisma } from "@polaris/db";
import * as own from "@/lib/polar/board-statuses";

export async function readOwnBoard(userId: string): Promise<own.OwnBoard> {
    const row = await prisma.polarBoard.findUnique({ where: { userId }, select: { data: true } });
    return own.storedBoard(row?.data);
}

/** Read and written in one transaction holding the row, so two changes sent
 *  together do not undo each other. */
export async function changeOwnBoard(userId: string, change: own.BoardChange): Promise<own.OwnBoard> {
    return prisma.$transaction(async (db) => {
        await db.polarBoard.createMany({
            data: [{ userId, data: own.EMPTY_BOARD }],
            skipDuplicates: true
        });
        await db.$queryRaw`SELECT 1 FROM "PolarBoard" WHERE "userId" = ${userId}::uuid FOR UPDATE`;
        const row = await db.polarBoard.findUnique({ where: { userId }, select: { data: true } });
        const board = own.changedBoard(own.storedBoard(row?.data), change);
        await db.polarBoard.update({
            where: { userId },
            data: { data: { statuses: [...board.statuses], placed: board.placed } }
        });
        return board;
    });
}
