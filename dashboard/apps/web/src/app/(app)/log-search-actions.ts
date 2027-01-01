"use server";

/** Saved log searches. Each change answers with the whole list again. */

import { requireUser } from "@/lib/session";
import * as searches from "@/lib/log-searches";
import { readerWords } from "@/lib/i18n/reader-words";
import type { SavedLogSearch } from "@/lib/log-explore";

type Reply = { searches?: SavedLogSearch[]; error?: string };

export async function listLogSearchesAction(): Promise<Reply> {
    const user = await requireUser();
    return answer(user.id, async () => undefined);
}

export async function saveLogSearchAction(input: unknown): Promise<Reply> {
    const user = await requireUser();
    return answer(user.id, () => searches.saveLogSearch(user.id, input));
}

export async function deleteLogSearchAction(id: string): Promise<Reply> {
    const user = await requireUser();
    return answer(user.id, () => searches.deleteLogSearch(user.id, id));
}

async function answer(userId: string, change: () => Promise<void>): Promise<Reply> {
    try {
        await change();
        return { searches: await searches.listLogSearches(userId) };
    } catch (caught) {
        const t = await readerWords("components");
        if (caught instanceof searches.LogSearchesFull)
            return { error: t("logViewer.saved.full", { count: searches.LOG_SEARCH_CAP }) };
        console.error(caught);
        return { error: t("logViewer.saved.failed") };
    }
}
