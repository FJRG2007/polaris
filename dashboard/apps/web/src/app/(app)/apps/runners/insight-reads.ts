/**
 * What the insight and test screens ask for. As in `reads.ts`, a repository
 * named by the browser is first found among the signed-in person's own pools.
 */

import { z } from "zod";
import { repoKey } from "./reads";
import { requirePermission } from "@/lib/session";
import type { Read } from "@/lib/runners/actions-api";
import { findServedRepo } from "@/lib/runners/served-repos";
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
