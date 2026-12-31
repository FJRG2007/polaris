/**
 * The history of what was done to each machine, and the machines that pause by
 * themselves (`vm_operation`, `vm_idle`). Parameters bound, never string-built.
 *
 * Server-only.
 */

import { APP_ID } from "./store";
import { moveShares } from "./share-store";
import { moveProtected } from "./backup-store";
import { randomUUID } from "node:crypto";
import { host } from "@polaris/app-host";
import type { IdleReading } from "./idle";

const db = () => host.appData.openAppDatabase(APP_ID);

export type OperationStatus = "running" | "done" | "failed";

export interface OperationRow {
    readonly id: string;
    readonly connection_id: string;
    readonly instance: string;
    readonly action: string;
    readonly subject: string | null;
    readonly actor_id: string | null;
    readonly status: OperationStatus;
    readonly failure: string | null;
    readonly started_at: Date;
    readonly finished_at: Date | null;
}

export async function startOperation(entry: { connectionId: string; instance: string; action: string; subject: string | null; actorId: string | null }): Promise<string> {
    const id = randomUUID();
    await (await db()).execute(
        "INSERT INTO vm_operation (id, connection_id, instance, action, subject, actor_id, status) VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, 'running')",
        id,
        entry.connectionId,
        entry.instance,
        entry.action,
        entry.subject,
        entry.actorId
    );
    return id;
}

export async function finishOperation(id: string, failure: string | null): Promise<void> {
    await (await db()).execute(
        "UPDATE vm_operation SET status = $2, failure = $3, finished_at = now() WHERE id = $1::uuid",
        id,
        failure ? "failed" : "done",
        failure
    );
}

export const OPERATIONS_PAGE = 50;

/** One page of the history, newest first: of one machine, or of every one. */
export async function listOperations(filter: { connectionId?: string; instance?: string; before?: { at: Date; id: string } }): Promise<OperationRow[]> {
    return (await db()).query<OperationRow>(
        `SELECT id, connection_id, instance, action, subject, actor_id, status, failure, started_at, finished_at
           FROM vm_operation
          WHERE ($1::uuid IS NULL OR connection_id = $1::uuid)
            AND ($2::text IS NULL OR instance = $2::text)
            AND ($3::timestamptz IS NULL OR (started_at, id) < ($3::timestamptz, $4::uuid))
          ORDER BY started_at DESC, id DESC
          LIMIT $5`,
        filter.connectionId ?? null,
        filter.instance ?? null,
        filter.before?.at ?? null,
        filter.before?.id ?? null,
        OPERATIONS_PAGE + 1
    );
}

/** Close what a restart cut short, and drop what is older than ninety days. */
export async function tidyOperations(): Promise<void> {
    const open = await db();
    await open.execute("UPDATE vm_operation SET status = 'failed', failure = 'interrupted', finished_at = now() WHERE status = 'running' AND started_at < now() - interval '1 hour' AND NOT EXISTS (SELECT 1 FROM vm_move WHERE vm_move.id = vm_operation.id)");
    await open.execute("DELETE FROM vm_operation WHERE started_at < now() - interval '90 days'");
}

/** A machine now lives on another server: its history and its wait follow it. */
export async function moveMachine(from: string, instance: string, to: string): Promise<void> {
    const open = await db();
    await open.execute("UPDATE vm_operation SET connection_id = $3::uuid WHERE connection_id = $1::uuid AND instance = $2", from, instance, to);
    await moveProtected(from, instance, to);
    await moveShares(from, instance, to);
    await forgetIdle(to, instance);
    // The new server counts its use from zero, so the first reading there has nothing to be compared with.
    await open.execute(
        "UPDATE vm_idle SET connection_id = $3::uuid, active_at = now(), paused_at = NULL, read_at = NULL WHERE connection_id = $1::uuid AND instance = $2",
        from,
        instance,
        to
    );
}

export interface IdleRow {
    readonly connection_id: string;
    readonly instance: string;
    readonly minutes: number;
    readonly read_at: Date | null;
    readonly cpu_seconds: number | null;
    readonly network_bytes: number | null;
    readonly active_at: Date;
    readonly paused_at: Date | null;
}

const IDLE_COLUMNS = "connection_id, instance, minutes, read_at, cpu_seconds, network_bytes, active_at, paused_at";

export async function listIdle(connectionId?: string): Promise<IdleRow[]> {
    return (await db()).query<IdleRow>(`SELECT ${IDLE_COLUMNS} FROM vm_idle WHERE $1::uuid IS NULL OR connection_id = $1::uuid`, connectionId ?? null);
}

export async function findIdle(connectionId: string, instance: string): Promise<IdleRow | null> {
    const rows = await (await db()).query<IdleRow>(`SELECT ${IDLE_COLUMNS} FROM vm_idle WHERE connection_id = $1::uuid AND instance = $2`, connectionId, instance);
    return rows[0] ?? null;
}

/** Pause it after this many minutes unused; the count starts now. */
export async function saveIdle(connectionId: string, instance: string, minutes: number): Promise<void> {
    await (await db()).execute(
        `INSERT INTO vm_idle (connection_id, instance, minutes) VALUES ($1::uuid, $2, $3)
         ON CONFLICT (connection_id, instance) DO UPDATE SET minutes = EXCLUDED.minutes, active_at = now()`,
        connectionId,
        instance,
        minutes
    );
}

export async function forgetIdle(connectionId: string, instance: string): Promise<void> {
    await (await db()).execute("DELETE FROM vm_idle WHERE connection_id = $1::uuid AND instance = $2", connectionId, instance);
}

/** Somebody is working in it: the count starts again. */
export async function touchIdle(connectionId: string, instance: string): Promise<void> {
    await (await db()).execute("UPDATE vm_idle SET active_at = now(), paused_at = NULL WHERE connection_id = $1::uuid AND instance = $2", connectionId, instance);
}

/** Keep one reading, never moving `active_at` back behind somebody's own touch. */
export async function recordReading(connectionId: string, instance: string, reading: IdleReading, activeAt: Date): Promise<void> {
    await (await db()).execute(
        `UPDATE vm_idle SET read_at = $3::timestamptz, cpu_seconds = $4::float8, network_bytes = $5::float8,
                active_at = GREATEST(active_at, $6::timestamptz), paused_at = NULL
          WHERE connection_id = $1::uuid AND instance = $2`,
        connectionId,
        instance,
        reading.at,
        reading.cpuSeconds,
        reading.networkBytes,
        activeAt
    );
}

/**
 * Claim the pause of a machine unused since `activeAt`. False when somebody
 * began to use it after it was read: it is then left running.
 */
export async function claimIdlePause(connectionId: string, instance: string, activeAt: Date): Promise<boolean> {
    const claimed = await (await db()).query<{ instance: string }>(
        "UPDATE vm_idle SET paused_at = now() WHERE connection_id = $1::uuid AND instance = $2 AND paused_at IS NULL AND active_at < $3::timestamptz + interval '1 millisecond' RETURNING instance",
        connectionId,
        instance,
        activeAt
    );
    return claimed.length > 0;
}

export async function releaseIdlePause(connectionId: string, instance: string): Promise<void> {
    await (await db()).execute("UPDATE vm_idle SET paused_at = NULL WHERE connection_id = $1::uuid AND instance = $2", connectionId, instance);
}
