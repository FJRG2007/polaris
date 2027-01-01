/**
 * The machine tables, typed by hand: the generated client learns them when
 * `prisma generate` runs, and this is the one place that says their shape.
 */

import { prisma } from "@polaris/db";

export interface MachineRow {
    sessionId: string;
    size: string;
    cpus: number | null;
    memoryMb: number | null;
    pausedAt: Date | null;
    pausedBy: string | null;
    pausedSeconds: number;
    usedAt: Date | null;
    startedFromId: string | null;
    warnedAt: Date | null;
    removedAt: Date | null;
}

export interface EnvironmentMachineRow {
    environmentId: string;
    size: string;
    cpus: number | null;
    memoryMb: number | null;
    idlePauseMinutes: number | null;
    maxRunMinutes: number | null;
    deleteArchivedDays: number | null;
}

export interface SavedMachineRow {
    id: string;
    ownerId: string;
    name: string;
    hostId: string | null;
    image: string;
    sessionId: string | null;
    state: string;
    sizeBytes: bigint | null;
    copy: boolean;
    createdAt: Date;
}

export interface PreviewShareRow {
    id: string;
    sessionId: string;
    createdById: string;
    port: number;
    tokenHash: string;
    passwordHash: string | null;
    expiresAt: Date | null;
    revokedAt: Date | null;
    createdAt: Date;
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
}

export interface MachineDb {
    agentMachine: Table<MachineRow>;
    agentEnvironmentMachine: Table<EnvironmentMachineRow>;
    agentSavedMachine: Table<SavedMachineRow>;
    agentPreviewShare: Table<PreviewShareRow>;
}

export const machineDb = (): MachineDb => prisma as unknown as MachineDb;

/** Which of these sessions have their machine paused. */
export async function pausedSessionIds(ids: readonly string[]): Promise<Set<string>> {
    const table = machineDb().agentMachine;
    if (!table || ids.length === 0) return new Set();
    const rows = await table.findMany({
        where: { sessionId: { in: [...ids] }, pausedAt: { not: null } },
        select: { sessionId: true }
    });
    return new Set(rows.map((row) => row.sessionId));
}
