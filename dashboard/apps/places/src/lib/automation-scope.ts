/**
 * What an automation's areas are read against on each run: the devices at its
 * place with the room each is in and the labels each carries, and the floor
 * each room is on. A device in no room still counts for the whole place and for
 * its labels. All of them, however large the place: read in keyset batches.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { switchSettingsView } from "./switch-kinds";
import type { TargetScope } from "./automation-kinds";

/** Rows read per round trip. A batch size, not a limit: every row is read. */
const BATCH = 1000;

/**
 * Every row a keyset page reader answers, in id order, one batch per round
 * trip. A place is as large as it is - an airport or a campus has far more
 * than any one page - so the scope never stops at a count.
 */
async function everyRow<T extends { id: string }>(page: (cursor: string | null) => Promise<T[]>): Promise<T[]> {
    const rows: T[] = [];
    for (let cursor: string | null = null; ; ) {
        const batch = await page(cursor);
        rows.push(...batch);
        if (batch.length < BATCH) return rows;
        cursor = batch[batch.length - 1]!.id;
    }
}

export async function targetScope(installedAppId: string, placeId: string): Promise<TargetScope> {
    const [devices, rooms] = await Promise.all([
        everyRow((cursor) =>
            prisma.placeDevice.findMany({
                where: { installedAppId, placeId, ...(cursor ? { id: { gt: cursor } } : {}) },
                select: {
                    id: true,
                    kind: true,
                    controllable: true,
                    roomId: true,
                    switchSettings: true,
                    labels: { select: { labelId: true } }
                },
                orderBy: { id: "asc" },
                take: BATCH
            })
        ),
        everyRow((cursor) =>
            prisma.placeRoom.findMany({
                where: { installedAppId, placeId, ...(cursor ? { id: { gt: cursor } } : {}) },
                select: { id: true, floorId: true },
                orderBy: { id: "asc" },
                take: BATCH
            })
        )
    ]);
    return {
        devices: devices.map(({ labels, switchSettings, ...device }) => ({
            ...device,
            switchSettings: switchSettingsView(switchSettings),
            labelIds: labels.map((label) => label.labelId)
        })),
        rooms: rooms.map((room) => ({ id: room.id, floorId: room.floorId ?? "" }))
    };
}
