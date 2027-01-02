/**
 * The always-on tables and the agent's new columns, typed by hand. The
 * generated client does not know them until `prisma generate` runs; this is the
 * one place that says their shape.
 */

import { prisma } from "@polaris/db";

export interface AgentRecord {
    id: string;
    ownerId: string;
    orgId: string | null;
    name: string;
    description: string;
    instructions: string;
    engine: string;
    account: string | null;
    connectorIds: string[];
    skills: string[];
    web: boolean;
    models: unknown;
    permission: unknown;
    shared: boolean;
    alwaysOn: boolean;
    paused: boolean;
    pausedReason: string | null;
    avatar: string;
    triggers: unknown;
    eventNames: string[];
    limits: unknown;
    codeRepoId: string | null;
    codeMode: string;
    delivery: string;
    nextRunAt: Date | null;
    checkBackAt: Date | null;
    checkBackNote: string | null;
    failures: number;
    leaseUntil: Date | null;
    leaseRunId: string | null;
    hookPublicId: string | null;
    hookSecret: Uint8Array | null;
    hookNonce: Uint8Array | null;
    hookKeyId: string | null;
}

export interface RunRecord {
    id: string;
    agentId: string;
    userId: string;
    trigger: string;
    input: string;
    status: string;
    notBefore: Date | null;
    attempts: number;
    leaseUntil: Date | null;
    threadId: string | null;
    sessionId: string | null;
    taskId: string | null;
    summary: string;
    error: string | null;
    costUsd: number;
    seenAt: Date | null;
    dedupeKey: string | null;
    createdAt: Date;
    startedAt: Date | null;
    finishedAt: Date | null;
}

export interface NoteRecord {
    id: string;
    agentId: string;
    userId: string;
    name: string;
    body: string;
    updatedAt: Date;
}

export interface ApprovalRecord {
    id: string;
    agentId: string;
    runId: string;
    userId: string;
    tool: string;
    title: string;
    input: unknown;
    status: string;
    result: string | null;
    createdAt: Date;
    answeredAt: Date | null;
}

export interface GrantRecord {
    id: string;
    agentId: string;
    principalType: string;
    principalId: string;
    level: string;
}

// The arguments are Prisma's own; only the rows are stated.
type Args = Record<string, unknown>;
export interface Table<Row> {
    findMany(args?: Args): Promise<Row[]>;
    findFirst(args?: Args): Promise<Row | null>;
    findUnique(args: Args): Promise<Row | null>;
    create(args: Args): Promise<Row>;
    update(args: Args): Promise<Row>;
    updateMany(args: Args): Promise<{ count: number }>;
    upsert(args: Args): Promise<Row>;
    deleteMany(args: Args): Promise<{ count: number }>;
    count(args?: Args): Promise<number>;
    aggregate(args: Args): Promise<{ _sum: { costUsd: number | null } }>;
}

export interface AlwaysOnDb {
    polarAgent: Table<AgentRecord>;
    polarAgentRun: Table<RunRecord>;
    polarAgentNote: Table<NoteRecord>;
    polarAgentApproval: Table<ApprovalRecord>;
    polarAgentGrant: Table<GrantRecord>;
}

export const alwaysOnDb = (): AlwaysOnDb => prisma as unknown as AlwaysOnDb;
