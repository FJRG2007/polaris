/**
 * What the insight and test screens ask for. As in `reads.ts`, a repository
 * named by the browser is first found among the signed-in person's own pools.
 */

import { z } from "zod";
import { repoKey } from "./reads";
import { requirePermission } from "@/lib/session";
import type { Read } from "@/lib/runners/actions-api";
import { findServedRepo } from "@/lib/runners/served-repos";
import * as tests from "@/lib/runners/test-results";
import { readFigures, type Insight } from "@/lib/runners/insight";
import { ensureBackfill, pruneHistory } from "@/lib/runners/history";

const DAY_MS = 24 * 60 * 60 * 1000;

export const insightQuery = z.object({ repo: repoKey, days: z.enum(["7", "30", "90"]) });

export async function servedRepo(key: string) {
    const user = await requirePermission("system.manage");
    return findServedRepo(user.id, key);
}

export interface InsightView extends Insight {
    /** Older runs are still being read from GitHub. */
    backfilling: boolean;
}

export async function readInsight({ repo: key, days }: z.infer<typeof insightQuery>): Promise<Read<InsightView>> {
    const repo = await servedRepo(key);
    if (!repo) return { problem: "missing" };
    await pruneHistory();
    const backfilling = await ensureBackfill(repo);
    const since = new Date(Date.now() - Number(days) * DAY_MS);
    return { data: { ...(await readFigures(key, since)), backfilling } };
}

export const testsQuery = z.object({
    repo: repoKey,
    run: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
});
export const testHistoryQuery = z.object({ repo: repoKey, suite: z.string().max(200), name: z.string().max(300) });

export async function readRunTests({ repo: key, run }: z.infer<typeof testsQuery>): Promise<Read<tests.TestsView>> {
    const repo = await servedRepo(key);
    if (!repo) return { problem: "missing" };
    // Opening this tab first still needs the runs to look in.
    await ensureBackfill(repo);
    return { data: await tests.readTests(repo, run) };
}

export async function readOneTest(input: z.infer<typeof testHistoryQuery>): Promise<Read<tests.CaseView[]>> {
    const repo = await servedRepo(input.repo);
    if (!repo) return { problem: "missing" };
    return { data: await tests.readTestHistory(repo, input.suite, input.name) };
}
