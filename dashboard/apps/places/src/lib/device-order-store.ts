/**
 * Keeping each account's device order for a place.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { existingTargets } from "./favorites";
import { ORDER_LIMIT, mergeOrder } from "./device-order";

interface Where {
    readonly userId: string;
    readonly installedAppId: string;
    readonly placeId: string;
}

export async function readDeviceOrder(where: Where): Promise<string[]> {
    const row = await prisma.placeDeviceOrder.findUnique({
        where: { userId_installedAppId_placeId: where },
        select: { targets: true }
    });
    return row?.targets ?? [];
}

/** Merge a rearranged room or tab into the list, dropping what no longer exists
 *  so the list never outgrows the place. */
export async function saveDeviceOrder(where: Where, moved: readonly string[]): Promise<void> {
    const merged = mergeOrder(await readDeviceOrder(where), moved);
    const kept = await existingTargets(where.installedAppId, merged);
    const targets = merged.filter((key) => kept.has(key)).slice(0, ORDER_LIMIT);
    await prisma.placeDeviceOrder.upsert({
        where: { userId_installedAppId_placeId: where },
        create: { ...where, targets },
        update: { targets }
    });
}
