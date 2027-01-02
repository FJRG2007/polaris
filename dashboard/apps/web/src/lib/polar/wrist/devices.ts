/** The watches an account added. Server-only, and not an action: it takes the account. */

import { listDeviceSessions } from "@/lib/device-sessions/sessions";

export interface WatchRow {
    readonly id: string;
    readonly name: string;
    readonly lastUsedAt: string | null;
}

export async function watchesOf(userId: string): Promise<WatchRow[]> {
    const rows = await listDeviceSessions(userId);
    return rows
        .filter((row) => row.kind === "watch")
        .map((row) => ({ id: row.id, name: row.name, lastUsedAt: row.lastUsedAt }));
}
