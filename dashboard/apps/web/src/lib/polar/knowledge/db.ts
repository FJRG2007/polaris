/**
 * The knowledge tables, typed by hand. The generated client does not know them
 * until `prisma generate` runs; this is the one place that says their shape.
 */

import { prisma } from "@polaris/db";

export interface KnowledgeRecord {
    id: string;
    ownerId: string;
    orgId: string | null;
    name: string;
    description: string;
    family: string | null;
    refreshMinutes: number;
}

export interface SourceRecord {
    id: string;
    knowledgeId: string;
    addedById: string;
    kind: string;
    label: string;
    config: unknown;
    content: Uint8Array | null;
    status: string;
    error: string;
    bytes: number;
    passages: number;
    mark: string;
    readAt: Date | null;
    nextAt: Date | null;
    leaseUntil: Date | null;
    createdAt: Date;
}

export interface ChunkRecord {
    id: string;
    knowledgeId: string;
    sourceId: string;
    part: string;
    ordinal: number;
    title: string;
    heading: string;
    text: string;
    hash: string;
    embedding: Uint8Array | null;
}

export interface LinkRecord {
    knowledgeId: string;
    agentId: string | null;
    projectId: string | null;
    threadId: string | null;
}

/** The calls made on these tables, and no more. */
interface Table<Row> {
    findMany(args: Record<string, unknown>): Promise<Row[]>;
    findFirst(args: Record<string, unknown>): Promise<Row | null>;
    findUnique(args: Record<string, unknown>): Promise<Row | null>;
    count(args: Record<string, unknown>): Promise<number>;
    create(args: Record<string, unknown>): Promise<Row>;
    createMany(args: Record<string, unknown>): Promise<{ count: number }>;
    update(args: Record<string, unknown>): Promise<Row>;
    updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
    deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
}

interface KnowledgeTables {
    polarKnowledge: Table<KnowledgeRecord>;
    polarKnowledgeSource: Table<SourceRecord>;
    polarKnowledgeChunk: Table<ChunkRecord>;
    polarKnowledgeLink: Table<LinkRecord>;
}

export const db = prisma as unknown as KnowledgeTables;
