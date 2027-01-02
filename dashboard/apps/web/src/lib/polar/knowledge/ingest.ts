/**
 * Reading sources in the background. A source due is claimed with a lease, so
 * a pass that dies is picked up by a later one: its passages are replaced only
 * once it was read whole, and reading it for search goes on where it stopped.
 *
 * Server-only.
 */

import { chunkText } from "./chunk";
import { prisma } from "@polaris/db";
import { knowledgeRole } from "./access";
import { db, type SourceRecord } from "./db";
import { packVector, signBytes } from "./rank";
import type { SourceError, SourceKind } from "./shared";
import { digest, readSource, SourceFailure, type Part } from "./read";

const AT_ONCE = 2;
const PER_PASS = 8;
const LEASE_MS = 10 * 60_000;
const RETRY_MS = 60 * 60_000;
const EMBED_BATCH = 64;

/** The kinds that can change behind the collection's back. */
const REREAD: ReadonlySet<SourceKind> = new Set(["drive", "note", "web", "database"]);

export interface IngestDeps {
    read: typeof readSource;
    /** Vectors for these texts with the collection owner's access, or why not. */
    embed: (ownerId: string, family: string, texts: string[]) => Promise<number[][] | SourceError>;
}

export async function ownerVectors(ownerId: string, family: string, texts: string[]): Promise<number[][] | SourceError> {
    const [{ polarAccessFor }, { embedWithFailover }] = await Promise.all([
        import("@/lib/polar/access"),
        import("@/lib/polar/gateway/embeddings")
    ]);
    const access = await polarAccessFor(ownerId);
    const answer = await embedWithFailover(
        ownerId,
        access,
        family,
        texts,
        undefined,
        AbortSignal.timeout(60_000)
    );
    if ("embeddings" in answer) return answer.embeddings;
    return answer.kind === "limit" ? "search_limit" : "search_key";
}

const DEPS: IngestDeps = { read: readSource, embed: ownerVectors };

/** Replace a source's passages, carrying over what unchanged ones were already
 *  read for search with, so nothing is paid for twice. */
async function keepPassages(source: SourceRecord, parts: readonly Part[]): Promise<number> {
    const old = await prisma.$queryRawUnsafe<{ hash: string; embedding: Uint8Array; signs: Uint8Array }[]>(
        `SELECT "hash", "embedding", "signs" FROM "PolarKnowledgeChunk" WHERE "sourceId" = $1::uuid AND "embedding" IS NOT NULL`,
        source.id
    );
    const known = new Map(old.map((row) => [row.hash, row]));
    const rows = parts.flatMap((part) =>
        chunkText(part.text).map((passage, ordinal) => {
            const hash = digest(`${part.title}\n${passage.heading}\n${passage.text}`);
            const kept = known.get(hash);
            return {
                knowledgeId: source.knowledgeId,
                sourceId: source.id,
                part: part.part,
                ordinal,
                title: part.title,
                heading: passage.heading,
                text: passage.text,
                hash,
                embedding: kept?.embedding ?? null,
                signs: kept?.signs ?? null
            };
        })
    );
    await prisma.$transaction(async (transaction) => {
        const tables = transaction as unknown as typeof db;
        await tables.polarKnowledgeChunk.deleteMany({ where: { sourceId: source.id } });
        for (let at = 0; at < rows.length; at += 500) {
            await tables.polarKnowledgeChunk.createMany({ data: rows.slice(at, at + 500) });
        }
    });
    return rows.length;
}

/** Read for search by meaning whatever of this source is not yet. */
async function embedMissing(source: SourceRecord, deps: IngestDeps): Promise<SourceError | null> {
    const base = await db.polarKnowledge.findUnique({
        where: { id: source.knowledgeId },
        select: { ownerId: true, family: true }
    });
    if (!base?.family) return null;
    for (;;) {
        const missing = await db.polarKnowledgeChunk.findMany({
            where: { sourceId: source.id, embedding: null },
            select: { id: true, title: true, heading: true, text: true },
            take: EMBED_BATCH
        });
        if (missing.length === 0) return null;
        const vectors = await deps.embed(
            base.ownerId,
            base.family,
            missing.map((row) => [row.title, row.heading, row.text].filter(Boolean).join("\n"))
        );
        if (typeof vectors === "string") return vectors;
        if (vectors.length !== missing.length) return "failed";
        await prisma.$transaction(
            missing.map((row, index) =>
                prisma.$executeRawUnsafe(
                    `UPDATE "PolarKnowledgeChunk" SET "embedding" = $2, "signs" = $3 WHERE "id" = $1::uuid`,
                    row.id,
                    packVector(vectors[index]!),
                    signBytes(vectors[index]!)
                )
            )
        );
        await db.polarKnowledgeSource.updateMany({
            where: { id: source.id },
            data: { leaseUntil: new Date(Date.now() + LEASE_MS) }
        });
    }
}

export async function readOne(source: SourceRecord, deps: IngestDeps = DEPS): Promise<void> {
    const base = await db.polarKnowledge.findUnique({
        where: { id: source.knowledgeId },
        select: { refreshMinutes: true }
    });
    if (!base) return;
    const again = REREAD.has(source.kind as SourceKind)
        ? new Date(Date.now() + base.refreshMinutes * 60_000)
        : null;
    const settle = (data: Record<string, unknown>) =>
        db.polarKnowledgeSource.updateMany({ where: { id: source.id }, data: { leaseUntil: null, ...data } });
    try {
        // Whoever added it must still be allowed to add to the collection.
        const role = await knowledgeRole(source.addedById, source.knowledgeId);
        if (role !== "owner" && role !== "edit") throw new SourceFailure("no_access");
        const result = await deps.read(source);
        let passages = source.passages;
        let read: Record<string, unknown> = {};
        if (result.kind === "parts") {
            passages = await keepPassages(source, result.parts);
            // Bytes kept for the first read are dropped with it.
            read = { passages, bytes: result.bytes, mark: result.mark, content: null };
            await settle({ ...read, leaseUntil: new Date(Date.now() + LEASE_MS) });
        }
        const refused = await embedMissing(source, deps);
        await settle({
            ...read,
            status: "ready",
            error: refused ?? "",
            readAt: new Date(),
            nextAt: refused ? new Date(Date.now() + RETRY_MS) : again
        });
    } catch (error) {
        const code = error instanceof SourceFailure ? error.code : "failed";
        if (!(error instanceof SourceFailure))
            console.error(`polar knowledge: reading a source failed (${(error as Error).name})`);
        // Taken away at its origin: what was read of it goes with it.
        const gone = code === "gone" || code === "no_access";
        if (gone) await db.polarKnowledgeChunk.deleteMany({ where: { sourceId: source.id } });
        await settle({
            status: "failed",
            error: code,
            ...(gone ? { passages: 0, mark: "" } : {}),
            nextAt: again
        });
    }
}

/** One scheduled pass over the sources that are due. */
export async function runKnowledgePass(deps: IngestDeps = DEPS): Promise<number> {
    const now = new Date();
    const due = await db.polarKnowledgeSource.findMany({
        where: { nextAt: { lte: now }, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
        orderBy: { nextAt: "asc" },
        take: PER_PASS
    });
    let next = 0;
    let read = 0;
    const worker = async () => {
        while (next < due.length) {
            const source = due[next++]!;
            const claimed = await db.polarKnowledgeSource.updateMany({
                where: { id: source.id, OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
                data: {
                    leaseUntil: new Date(Date.now() + LEASE_MS),
                    ...(source.status === "ready" ? {} : { status: "reading" })
                }
            });
            if (claimed.count === 0) continue;
            await readOne(source, deps);
            read++;
        }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    return read;
}
