/**
 * The rule tables, typed by hand. The generated client does not know them until
 * `prisma generate` runs; this is the one place that says their shape, and can
 * be replaced by `prisma` itself once it does.
 */

import { prisma } from "@polaris/db";

export interface RuleRow {
    id: string;
    level: string;
    ownerId: string;
    position: number;
    name: string;
    mode: string;
    definition: unknown;
    version: number;
    deletedAt: Date | null;
}

export interface VersionRow {
    id: string;
    ruleId: string;
    version: number;
    change: string;
    name: string;
    mode: string;
    definition: unknown;
    changedById: string | null;
    changedAt: Date;
}

export interface MatchRow {
    id: string;
    at: Date;
    ruleId: string;
    ruleName: string;
    level: string;
    ownerId: string;
    userId: string | null;
    phase: string;
    action: string;
    surface: string;
    provider: string;
    model: string;
    kind: string;
    sample: string;
    watching: boolean;
}

// The arguments are Prisma's own; only the rows are stated.
type Args = Record<string, unknown>;
interface Table<Row> {
    findMany(args?: Args): Promise<Row[]>;
    findFirst(args?: Args): Promise<Row | null>;
    findUnique(args: Args): Promise<Row | null>;
    create(args: Args): Promise<Row>;
    createMany(args: Args): Promise<{ count: number }>;
    update(args: Args): Promise<Row>;
    upsert(args: Args): Promise<Row>;
    deleteMany(args: Args): Promise<{ count: number }>;
    count(args?: Args): Promise<number>;
    groupBy(args: Args): Promise<Array<{ ruleId: string; _count: { _all: number } }>>;
}

export interface RulesDb {
    polarRule: Table<RuleRow>;
    polarRuleVersion: Table<VersionRow>;
    polarRuleMatch: Table<MatchRow>;
    polarRuleGrant: Table<{ userId: string; ask: string; expiresAt: Date }>;
    polarRuleRevision: Table<{ scope: string; revision: number }>;
    $transaction<T>(run: (tx: RulesDb) => Promise<T>): Promise<T>;
}

export const rulesDb = (): RulesDb => prisma as unknown as RulesDb;
