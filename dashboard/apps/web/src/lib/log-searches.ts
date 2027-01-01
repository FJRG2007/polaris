/** The log searches somebody kept, offered again on every log they open. */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { logSearchInputSchema, logSearchSchema, type SavedLogSearch } from "./log-explore";

/** Searches one person may keep. */
export const LOG_SEARCH_CAP = 50;

export class LogSearchesFull extends Error {}

export async function listLogSearches(userId: string): Promise<SavedLogSearch[]> {
    const rows = await prisma.logSearch.findMany({
        where: { userId },
        orderBy: { name: "asc" },
        take: LOG_SEARCH_CAP,
        select: { id: true, name: true, search: true }
    });
    return rows.flatMap((row) => {
        const search = logSearchSchema.safeParse(row.search);
        return search.success ? [{ id: row.id, name: row.name, search: search.data }] : [];
    });
}

/** Keeps a search under a name, over the one that had it. */
export async function saveLogSearch(userId: string, input: unknown): Promise<void> {
    const { name, search } = logSearchInputSchema.parse(input);
    const key = { userId_name: { userId, name } };
    const held = await prisma.logSearch.findUnique({ where: key, select: { id: true } });
    if (!held && (await prisma.logSearch.count({ where: { userId } })) >= LOG_SEARCH_CAP)
        throw new LogSearchesFull();
    await prisma.logSearch.upsert({ where: key, create: { userId, name, search }, update: { search } });
}

export async function deleteLogSearch(userId: string, id: unknown): Promise<void> {
    await prisma.logSearch.deleteMany({ where: { id: z.string().uuid().parse(id), userId } });
}
