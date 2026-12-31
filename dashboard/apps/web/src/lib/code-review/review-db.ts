/**
 * The two review memory tables, typed here because the generated client in this
 * checkout may be older than the schema. Delete once `prisma generate` has run
 * and use `prisma.reviewFinding` and `prisma.reviewGuidance` directly.
 */

import { prisma } from "@polaris/db";

export interface FindingRow {
    id: string;
    ownerId: string;
    repoKey: string;
    prNumber: number;
    path: string;
    mark: string;
    title: string;
    severity: string | null;
    state: string;
    reason: string | null;
    allowed: boolean;
    createdAt: Date;
    updatedAt: Date;
    closedAt: Date | null;
}

export interface GuidanceRow {
    id: string;
    ownerId: string;
    repoKey: string;
    sourceId: string;
    prNumber: number;
    path: string;
    title: string;
    reply: string;
    author: string;
    guidance: string | null;
    state: string;
    createdAt: Date;
    updatedAt: Date;
}

interface Delegate<Row> {
    findMany(args: object): Promise<Row[]>;
    findFirst(args: object): Promise<Row | null>;
    upsert(args: object): Promise<Row>;
    updateMany(args: object): Promise<{ count: number }>;
    deleteMany(args: object): Promise<{ count: number }>;
    count(args: object): Promise<number>;
    groupBy(args: object): Promise<Array<Record<string, unknown> & { _count: { _all: number } }>>;
}

const tables = () =>
    prisma as unknown as {
        reviewFinding: Delegate<FindingRow>;
        reviewGuidance: Delegate<GuidanceRow>;
    };

export const findings = (): Delegate<FindingRow> => tables().reviewFinding;
export const guidance = (): Delegate<GuidanceRow> => tables().reviewGuidance;
