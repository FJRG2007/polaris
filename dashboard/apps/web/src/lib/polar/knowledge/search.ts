/**
 * Hybrid search over the collections one account reaches: full text and, where
 * a collection is read by meaning, sign bits in the database rescored on the
 * whole vectors here; the two rankings merged. Plain PostgreSQL.
 *
 * Server-only.
 */

import { db } from "./db";
import { prisma } from "@polaris/db";
import { ownerVectors } from "./ingest";
import { reachableKnowledge } from "./access";
import { passageUrl, type KnowledgeHit } from "./shared";
import { bitString, cosine, fuse, signBytes, strengthOf, tsQueryOf, unpackVector, type Ranked } from "./rank";

const TEXT_MOST = 100;
const NEAR_MOST = 200;

interface Near extends Ranked {
    embedding: Uint8Array;
}

export interface SearchDeps {
    embed: typeof ownerVectors;
}

const DEPS: SearchDeps = { embed: ownerVectors };

function byWords(ids: string[], query: string): Promise<Ranked[]> {
    const wanted = tsQueryOf(query);
    if (!wanted) return Promise.resolve([]);
    return prisma.$queryRawUnsafe<Ranked[]>(
        `SELECT "id", "sourceId" FROM "PolarKnowledgeChunk"
          WHERE "knowledgeId" = ANY($1::uuid[]) AND "words" @@ to_tsquery('simple', $2)
          ORDER BY ts_rank_cd("words", to_tsquery('simple', $2)) DESC LIMIT ${TEXT_MOST}`,
        ids,
        wanted
    );
}

/** The collections read with one model, ranked by closeness to the query. */
async function byMeaning(ids: string[], vector: number[]): Promise<Ranked[]> {
    const bits = bitString(signBytes(vector));
    const near = await prisma.$queryRawUnsafe<Near[]>(
        `SELECT "id", "sourceId", "embedding" FROM "PolarKnowledgeChunk"
          WHERE "knowledgeId" = ANY($1::uuid[]) AND "bits" IS NOT NULL AND length("bits") = $3
          ORDER BY bit_count("bits" # $2::bit varying) LIMIT ${NEAR_MOST}`,
        ids,
        bits,
        bits.length
    );
    return near
        .map((row) => ({ id: row.id, sourceId: row.sourceId, closeness: cosine(unpackVector(row.embedding), vector) }))
        .sort((a, b) => b.closeness - a.closeness);
}

/** Search the asked collections (all reached ones when none are named), never
 *  one this account cannot read right now. */
export async function searchKnowledge(
    userId: string,
    query: string,
    options: { bases?: readonly string[]; limit?: number } = {},
    deps: SearchDeps = DEPS
): Promise<KnowledgeHit[]> {
    const reach = await reachableKnowledge(userId);
    const asked = options.bases?.length ? options.bases.filter((id) => reach.has(id)) : [...reach.keys()];
    if (asked.length === 0 || !query.trim()) return [];
    const bases = await db.polarKnowledge.findMany({
        where: { id: { in: asked } },
        select: { id: true, name: true, ownerId: true, family: true }
    });
    const rankings: Ranked[][] = [await byWords(asked, query)];
    // One query vector per model and per owner whose keys pay for it.
    const groups = new Map<string, { ownerId: string; family: string; ids: string[] }>();
    for (const base of bases) {
        if (!base.family) continue;
        const key = `${base.ownerId} ${base.family}`;
        const group = groups.get(key) ?? { ownerId: base.ownerId, family: base.family, ids: [] };
        group.ids.push(base.id);
        groups.set(key, group);
    }
    for (const group of [...groups.values()].slice(0, 4)) {
        try {
            const vectors = await deps.embed(group.ownerId, group.family, [query]);
            if (typeof vectors !== "string" && vectors[0]) rankings.push(await byMeaning(group.ids, vectors[0]));
        } catch (error) {
            // Words still answer when the model cannot be reached.
            console.warn(`polar knowledge: search by meaning skipped (${(error as Error).name})`);
        }
    }
    const best = fuse(rankings, Math.min(Math.max(options.limit ?? 8, 1), 20));
    if (best.length === 0) return [];
    const rows = await db.polarKnowledgeChunk.findMany({
        where: { id: { in: best.map((row) => row.id) } },
        select: { id: true, knowledgeId: true, title: true, heading: true, text: true }
    });
    const names = new Map(bases.map((base) => [base.id, base.name]));
    const byId = new Map(rows.map((row) => [row.id, row]));
    return best.flatMap((hit) => {
        const row = byId.get(hit.id);
        if (!row) return [];
        return [
            {
                chunkId: row.id,
                knowledgeId: row.knowledgeId,
                knowledge: names.get(row.knowledgeId) ?? "",
                title: row.title,
                heading: row.heading,
                text: row.text,
                url: passageUrl(row.knowledgeId, row.id),
                score: strengthOf(hit.score)
            }
        ];
    });
}

/** One passage, when this account may read its collection. */
export async function readPassage(userId: string, chunkId: string) {
    const row = await db.polarKnowledgeChunk.findUnique({
        where: { id: chunkId },
        select: { id: true, knowledgeId: true, sourceId: true, part: true, ordinal: true, title: true, heading: true, text: true }
    });
    if (!row || !(await reachableKnowledge(userId)).has(row.knowledgeId)) return null;
    const around = await db.polarKnowledgeChunk.findMany({
        where: { sourceId: row.sourceId, part: row.part, ordinal: { gte: row.ordinal - 1, lte: row.ordinal + 1 } },
        orderBy: { ordinal: "asc" },
        select: { text: true, ordinal: true }
    });
    return { ...row, around: around.map((entry) => entry.text), url: passageUrl(row.knowledgeId, row.id) };
}
