/**
 * The moves under way (`vm_move`): one row while a machine is on its way, gone
 * once it is there or back. Parameters bound, never string-built.
 *
 * Server-only.
 */

import { APP_ID } from "./store";
import { host } from "@polaris/app-host";
import type { MoveMode } from "./move-plan";

const db = () => host.appData.openAppDatabase(APP_ID);

/** `cleaning`: it is on the new server, and only the original is left to remove. */
export type MoveStage = "copying" | "stopping" | "cleaning";

export interface MoveRow {
    /** The operation in the history this move is. */
    readonly id: string;
    readonly from_connection: string;
    readonly to_connection: string;
    readonly instance: string;
    readonly mode: MoveMode;
    readonly stage: MoveStage;
    readonly bytes: number;
}

const COLUMNS = "id, from_connection, to_connection, instance, mode, stage, bytes";

/** Take the machine for one move; false while another has it. */
export async function claim(move: { id: string; from: string; to: string; instance: string; mode: MoveMode }): Promise<boolean> {
    const rows = await (await db()).query<{ id: string }>(
        `INSERT INTO vm_move (id, from_connection, to_connection, instance, mode) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)
         ON CONFLICT (instance, from_connection) DO NOTHING RETURNING id`,
        move.id,
        move.from,
        move.to,
        move.instance,
        move.mode
    );
    return rows.length > 0;
}

export async function beat(id: string, bytes: number): Promise<void> {
    await (await db()).execute("UPDATE vm_move SET beat_at = now(), bytes = $2::float8 WHERE id = $1::uuid", id, bytes);
}

export async function stage(id: string, next: MoveStage): Promise<void> {
    await (await db()).execute("UPDATE vm_move SET beat_at = now(), stage = $2 WHERE id = $1::uuid", id, next);
}

export async function end(id: string): Promise<void> {
    await (await db()).execute("DELETE FROM vm_move WHERE id = $1::uuid", id);
}

export async function find(id: string): Promise<MoveRow | null> {
    return (await (await db()).query<MoveRow>(`SELECT ${COLUMNS} FROM vm_move WHERE id = $1::uuid`, id))[0] ?? null;
}

/** The moves from or to a server. */
export async function ofConnection(connectionId: string): Promise<MoveRow[]> {
    return (await db()).query<MoveRow>(`SELECT ${COLUMNS} FROM vm_move WHERE from_connection = $1::uuid OR to_connection = $1::uuid`, connectionId);
}

/** Whether a machine is on its way, from this server or to it. */
export async function isMoving(connectionId: string, instance: string): Promise<boolean> {
    const rows = await (await db()).query<{ id: string }>(
        "SELECT id FROM vm_move WHERE instance = $2 AND (from_connection = $1::uuid OR to_connection = $1::uuid) LIMIT 1",
        connectionId,
        instance
    );
    return rows.length > 0;
}

/** Take over the moves that went silent, one taker each. */
export async function claimSilent(): Promise<MoveRow[]> {
    return (await db()).query<MoveRow>(`UPDATE vm_move SET beat_at = now() WHERE beat_at < now() - interval '3 minutes' RETURNING ${COLUMNS}`);
}
