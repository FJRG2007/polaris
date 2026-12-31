/**
 * The number each machine is protected under in Backups (`vm_backup`).
 * Parameters bound, never string-built.
 *
 * Server-only.
 */

import { APP_ID } from "./store";
import { randomUUID } from "node:crypto";
import { host } from "@polaris/app-host";

const db = () => host.appData.openAppDatabase(APP_ID);

export interface Protectable {
    readonly id: string;
    readonly connection_id: string;
    readonly instance: string;
}

/** Give each of these machines its number, those that have none yet. */
export async function numberMachines(connectionId: string, instances: readonly string[]): Promise<Protectable[]> {
    const open = await db();
    const read = () =>
        open.query<Protectable>("SELECT id, connection_id, instance FROM vm_backup WHERE connection_id = $1::uuid AND instance = ANY($2::text[])", connectionId, [...instances]);
    const known = new Set((await read()).map((row) => row.instance));
    for (const instance of instances) {
        if (known.has(instance)) continue;
        // Refused only when another request numbered it a moment before: read below.
        await open
            .execute(
                `INSERT INTO vm_backup (id, connection_id, instance)
                 SELECT $1::uuid, $2::uuid, $3::text WHERE NOT EXISTS (SELECT 1 FROM vm_backup WHERE connection_id = $2::uuid AND instance = $3::text)`,
                randomUUID(),
                connectionId,
                instance
            )
            .catch(() => {});
    }
    return read();
}

export async function findProtectable(id: string): Promise<Protectable | null> {
    return (await (await db()).query<Protectable>("SELECT id, connection_id, instance FROM vm_backup WHERE id = $1::uuid", id))[0] ?? null;
}

/** A machine moved: its copies follow it. One that once had its name there takes its place here. */
export async function moveProtected(from: string, instance: string, to: string): Promise<void> {
    await (await db()).execute(
        `UPDATE vm_backup SET connection_id = CASE WHEN connection_id = $1::uuid THEN $3::uuid ELSE $1::uuid END
          WHERE instance = $2::text AND connection_id IN ($1::uuid, $3::uuid)`,
        from,
        instance,
        to
    );
}
