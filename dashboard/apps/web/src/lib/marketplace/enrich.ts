/**
 * Fills what the catalog's sources leave out, from the model's own published
 * files: parameters, trained context and license. The public lists say little
 * (models.dev and OpenRouter give no size or license; the Hub's list gives no enigma:allow-private-value (public model catalog name)
 * context), so a stored row is linked to the Hugging Face repository holding
 * its weights (`weightsRepo`) and that repository's facts (`facts.ts`: GGUF
 * summary, safetensors count, `config.json`) are written onto every row that
 * shares it.
 *
 * Run by the scheduler a bounded batch at a time (`ENRICH_BATCH` repositories),
 * oldest first, so the whole catalog - rows stored before this existed
 * included - is read over a few runs and then again once a week. Reads go
 * through `modelFacts`, which caches a day and counts against the deployment's
 * Hub allowance. Nothing is guessed: a figure no file publishes stays null.
 *
 * Server-only, apart from the pure `factsPatch`.
 */

import { prisma } from "@polaris/db";
import { storedFactsOf } from "@/lib/marketplace/place-order";
import type { ModelFacts } from "@/lib/polar/local-models/facts";
import type { HfRefusal } from "@/lib/polar/local-models/hf-service";

/** Repositories read in one run. */
export const ENRICH_BATCH = 60;
/** How long a repository's facts are trusted before they are read again. */
export const ENRICH_EVERY_MS = 7 * 24 * 60 * 60_000;
/** How long a repository that could not be read waits before it is asked again. */
export const ENRICH_RETRY_MS = 6 * 60 * 60_000;
/** Who the Hub reads are charged to: the job, not a person. */
const CALLER = "system:market-enrich";
/** Rows one repository may update: the same weights listed by many providers. */
const ROWS_PER_REPO = 200;

/** A stored row as the patch weighs it. */
export interface PatchRow {
    readonly source: string;
    readonly paramsB: number | null;
    readonly contextTokens: number | null;
}

/**
 * What a repository's facts change on one row. The publisher's parameter count
 * replaces one read off the name. The trained context is a Hub row's context;
 * a provider's row keeps the limit it serves and only takes the trained one
 * when it published none. Pure.
 */
export function factsPatch(
    row: PatchRow,
    facts: Pick<ModelFacts, "paramsB" | "contextLength">
): { paramsB?: number; contextTokens?: number } {
    const patch: { paramsB?: number; contextTokens?: number } = {};
    if (facts.paramsB !== null && facts.paramsB !== row.paramsB) patch.paramsB = facts.paramsB;
    const context = facts.contextLength;
    if (
        context !== null &&
        (row.source === "huggingface" ? context !== row.contextTokens : row.contextTokens === null)
    )
        patch.contextTokens = context;
    return patch;
}

/**
 * Writes one repository's facts onto every row holding its weights, keeps them
 * for the orders by machine (`place-order.ts`), and marks the rows read.
 */
export async function applyFacts(
    repo: string,
    facts: (Pick<ModelFacts, "paramsB" | "contextLength"> & Partial<ModelFacts>) | null,
    now = new Date()
): Promise<number> {
    const rows = await prisma.modelMarketEntry.findMany({
        where: { weightsRepo: repo },
        select: { id: true, source: true, paramsB: true, contextTokens: true },
        take: ROWS_PER_REPO
    });
    let changed = 0;
    for (const row of rows) {
        const patch = facts ? factsPatch(row, facts) : {};
        if (Object.keys(patch).length === 0) continue;
        await prisma.modelMarketEntry.update({ where: { id: row.id }, data: patch });
        changed++;
    }
    await prisma.modelMarketEntry.updateMany({
        where: { weightsRepo: repo },
        data: {
            enrichedAt: now,
            ...(facts?.quants ? { localFacts: storedFactsOf(facts as ModelFacts) } : {})
        }
    });
    return changed;
}

/**
 * Links each open-weight row a provider lists to the Hub row of the same model
 * published by the same owner (the same `modelKey`, and a repository owner equal
 * to the owner in the provider's id or to its maker; the most downloaded when
 * several qualify), then copies what that Hub row knows and the provider row
 * does not: license, size and context. A re-upload under another owner is never
 * linked. Two bounded statements over indexed columns.
 */
export async function linkWeights(): Promise<void> {
    await prisma.$executeRaw`
        UPDATE "ModelMarketEntry" AS e
        SET "weightsRepo" = (
            SELECT h."modelId" FROM "ModelMarketEntry" AS h
            WHERE h."source" = 'huggingface' AND h."modelKey" = e."modelKey"
                AND lower(split_part(h."modelId", '/', 1)) IN (
                    CASE WHEN position('/' IN e."modelId") > 0
                        THEN lower(split_part(e."modelId", '/', 1)) END,
                    NULLIF(lower(e."maker"), '')
                )
            ORDER BY h."downloads" DESC, h."id" ASC
            LIMIT 1
        )
        WHERE e."weightsRepo" = '' AND e."openWeights" = true AND e."source" <> 'huggingface'
            AND e."modelKey" <> ''
            AND EXISTS (
                SELECT 1 FROM "ModelMarketEntry" AS h
                WHERE h."source" = 'huggingface' AND h."modelKey" = e."modelKey"
                    AND lower(split_part(h."modelId", '/', 1)) IN (
                        CASE WHEN position('/' IN e."modelId") > 0
                            THEN lower(split_part(e."modelId", '/', 1)) END,
                        NULLIF(lower(e."maker"), '')
                    )
            )`;
    await prisma.$executeRaw`
        UPDATE "ModelMarketEntry" AS e
        SET "license" = CASE WHEN e."license" = '' THEN h."license" ELSE e."license" END,
            "paramsB" = COALESCE(e."paramsB", h."paramsB"),
            "contextTokens" = COALESCE(e."contextTokens", h."contextTokens")
        FROM "ModelMarketEntry" AS h
        WHERE e."weightsRepo" <> '' AND e."source" <> 'huggingface'
            AND h."source" = 'huggingface' AND h."modelId" = e."weightsRepo"
            AND ((e."license" = '' AND h."license" <> '')
                OR (e."paramsB" IS NULL AND h."paramsB" IS NOT NULL)
                OR (e."contextTokens" IS NULL AND h."contextTokens" IS NOT NULL))`;
}

type ReadFacts = (
    userId: string,
    ids: readonly string[]
) => Promise<Map<string, ModelFacts | HfRefusal>>;

/** One bounded run: link, then read the facts of the repositories read longest ago. */
export async function enrichMarketplace(
    read?: ReadFacts,
    now = new Date()
): Promise<{ repos: number; changed: number; failed: number }> {
    await linkWeights();
    const stale = new Date(now.getTime() - ENRICH_EVERY_MS);
    const rows = await prisma.modelMarketEntry.findMany({
        where: {
            weightsRepo: { not: "" },
            OR: [{ enrichedAt: null }, { enrichedAt: { lt: stale } }]
        },
        orderBy: [
            { enrichedAt: { sort: "asc", nulls: "first" } },
            { downloads: "desc" },
            { id: "asc" }
        ],
        select: { weightsRepo: true },
        take: ENRICH_BATCH * 4
    });
    const repos = [...new Set(rows.map((row) => row.weightsRepo))].slice(0, ENRICH_BATCH);
    if (repos.length === 0) return { repos: 0, changed: 0, failed: 0 };
    const reader = read ?? (await import("@/lib/polar/local-models/hf-service")).modelFacts;
    const answers = await reader(CALLER, repos);
    const retryAt = new Date(now.getTime() - ENRICH_EVERY_MS + ENRICH_RETRY_MS);
    let changed = 0;
    let failed = 0;
    for (const repo of repos) {
        const value = answers.get(repo);
        // Busy, down or unreadable: asked again after ENRICH_RETRY_MS, behind the unread ones.
        // Gone or private: nothing to read, marked read.
        if (value === undefined || value === "rate-limited" || value === "unavailable") {
            failed++;
            await applyFacts(repo, null, retryAt);
            continue;
        }
        changed += await applyFacts(repo, value === "not-found" ? null : value, now);
    }
    return { repos: repos.length, changed, failed };
}
