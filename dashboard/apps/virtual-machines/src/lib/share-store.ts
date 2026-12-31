/**
 * Which machine each shared port belongs to (`vm_share`). Parameters bound, never
 * string-built.
 *
 * Server-only.
 */

import { APP_ID } from "./store";
import { host } from "@polaris/app-host";

const db = () => host.appData.openAppDatabase(APP_ID);

export interface ShareRow {
    readonly share_id: string;
    readonly owner_id: string;
    readonly connection_id: string;
    readonly instance: string;
    readonly host_id: string;
    readonly address: string;
    readonly missing_since: Date | null;
}

const COLUMNS = "share_id, owner_id, connection_id, instance, host_id, address, missing_since";

export async function list(connectionId?: string, instance?: string): Promise<ShareRow[]> {
    return (await db()).query<ShareRow>(
        `SELECT ${COLUMNS} FROM vm_share WHERE ($1::uuid IS NULL OR connection_id = $1::uuid) AND ($2::text IS NULL OR instance = $2::text)`,
        connectionId ?? null,
        instance ?? null
    );
}

export async function add(row: Omit<ShareRow, "missing_since">): Promise<void> {
    await (await db()).execute(
        "INSERT INTO vm_share (share_id, owner_id, connection_id, instance, host_id, address) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::uuid, $6)",
        row.share_id,
        row.owner_id,
        row.connection_id,
        row.instance,
        row.host_id,
        row.address
    );
}

export async function forget(shareId: string): Promise<void> {
    await (await db()).execute("DELETE FROM vm_share WHERE share_id = $1::uuid", shareId);
}

/** It leads here now. */
export async function placed(shareId: string, hostId: string, address: string): Promise<void> {
    await (await db()).execute("UPDATE vm_share SET host_id = $2::uuid, address = $3 WHERE share_id = $1::uuid", shareId, hostId, address);
}

/** Seen on its server, or not seen since now (kept when it was already missing). */
export async function seen(shareId: string, there: boolean): Promise<void> {
    await (await db()).execute(
        "UPDATE vm_share SET missing_since = CASE WHEN $2::boolean THEN NULL ELSE COALESCE(missing_since, now()) END WHERE share_id = $1::uuid",
        shareId,
        there
    );
}

/** A machine lives on another server: what is shared of it is still its own. */
export async function moveShares(from: string, instance: string, to: string): Promise<void> {
    await (await db()).execute("UPDATE vm_share SET connection_id = $3::uuid, missing_since = NULL WHERE connection_id = $1::uuid AND instance = $2", from, instance, to);
}
