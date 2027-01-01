/**
 * The tables of the external checks, typed by hand like the rules' own
 * (`rules/db.ts`), and for the same reason.
 */

import { prisma } from "@polaris/db";

/** The row of `PolarRuleRevision` that counts changes to the checks. */
export const CHECKS_REVISION = "checks:";

export interface CheckRow {
    id: string;
    level: string;
    ownerId: string;
    name: string;
    mode: string;
    phases: string[];
    timeoutMs: number;
    onFailure: string;
    includePerson: boolean;
    teams: string[];
    host: string;
    headerNames: string[];
    encrypted: Uint8Array;
    nonce: Uint8Array;
    keyId: string;
}

export interface CheckEventRow {
    id: string;
    at: Date;
    checkId: string;
    checkName: string;
    userId: string | null;
    phase: string;
    /** denied | failed */
    result: string;
    detail: string;
    reference: string;
    surface: string;
    provider: string;
    model: string;
    ms: number;
    watching: boolean;
}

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
}

export interface ChecksDb {
    polarCheck: Table<CheckRow>;
    polarCheckEvent: Table<CheckEventRow>;
    polarCheckWithheld: Table<{ userId: string; digest: string; at: Date }>;
    polarRuleRevision: Table<{ scope: string; revision: number }>;
    $transaction<T>(run: (tx: ChecksDb) => Promise<T>): Promise<T>;
}

export const checksDb = (): ChecksDb => prisma as unknown as ChecksDb;
