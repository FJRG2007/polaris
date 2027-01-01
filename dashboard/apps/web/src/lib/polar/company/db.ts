/**
 * The company tables, typed by hand. The generated client does not know them
 * until `prisma generate` runs; this is the one place that says their shape.
 */

import { prisma } from "@polaris/db";

export interface PolicyRow {
    id: string;
    scopeType: string;
    scopeId: string;
    orgId: string | null;
    rules: unknown;
    updatedById: string;
    updatedAt: Date;
}

export interface LimitRow {
    id: string;
    scopeType: string;
    scopeId: string;
    orgId: string | null;
    provider: string;
    model: string;
    metric: string;
    period: string;
    amount: number;
}

export interface CounterRow {
    limitId: string;
    userId: string;
    periodStart: Date;
    used: number;
    unpriced: number;
    raised: number;
}

export interface RequestRow {
    id: string;
    limitId: string;
    userId: string;
    orgId: string | null;
    periodStart: Date;
    status: string;
    granted: number;
    decidedById: string | null;
    createdAt: Date;
}

/** The calls made on these tables, and no more. */
interface Table<Row> {
    findMany(args: Record<string, unknown>): Promise<Row[]>;
    findUnique(args: Record<string, unknown>): Promise<Row | null>;
    upsert(args: Record<string, unknown>): Promise<Row>;
    createMany(args: Record<string, unknown>): Promise<{ count: number }>;
    updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
    deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
}

export interface CompanyDb {
    polarAccessPolicy: Table<PolicyRow>;
    polarSpendLimit: Table<LimitRow>;
    polarSpendCounter: Table<CounterRow>;
    polarLimitRequest: Table<RequestRow>;
}

export const companyDb = (): CompanyDb => prisma as unknown as CompanyDb;
