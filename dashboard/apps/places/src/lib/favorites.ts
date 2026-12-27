/**
 * Each account's favorite things on the devices screen, by `<kind>:<id>`.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { NAS_KIND, type HardwareKind } from "./device-list";

type FavoriteKind = "device" | HardwareKind;

const TARGET =
    /^(device|camera|ups|nas):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** The targets whose device, camera, UPS or NAS still exists. A target is not a
 *  foreign key, so nothing takes it away with what it names. */
export async function existingTargets(
    installedAppId: string,
    targets: readonly string[]
): Promise<ReadonlySet<string>> {
    const ids: Record<FavoriteKind, string[]> = { device: [], camera: [], ups: [], nas: [] };
    for (const target of targets) {
        const [, kind, id] = TARGET.exec(target) ?? [];
        if (kind && id) ids[kind as FavoriteKind].push(id);
    }
    const select = { id: true } as const;
    const [device, camera, ups, nas] = await Promise.all([
        ids.device.length > 0
            ? prisma.placeDevice.findMany({
                  where: { installedAppId, id: { in: ids.device } },
                  select
              })
            : [],
        ids.camera.length > 0
            ? prisma.camera.findMany({ where: { installedAppId, id: { in: ids.camera } }, select })
            : [],
        ids.ups.length > 0 ? prisma.ups.findMany({ where: { id: { in: ids.ups } }, select }) : [],
        ids.nas.length > 0
            ? prisma.storageConnection.findMany({
                  where: { kind: NAS_KIND, id: { in: ids.nas } },
                  select
              })
            : []
    ]);
    return new Set(
        Object.entries({ device, camera, ups, nas }).flatMap(([kind, rows]) =>
            rows.map((row) => `${kind}:${row.id}`)
        )
    );
}

/** This account's favorites, dropping the ones whose thing is gone. */
export async function listFavorites(userId: string, installedAppId: string): Promise<string[]> {
    const rows = await prisma.placeFavorite.findMany({
        where: { userId, installedAppId },
        orderBy: { createdAt: "asc" },
        select: { target: true }
    });
    const targets = rows.map((row) => row.target);
    const kept = await existingTargets(installedAppId, targets);
    const gone = targets.filter((target) => !kept.has(target));
    if (gone.length > 0) {
        await prisma.placeFavorite.deleteMany({
            where: { userId, installedAppId, target: { in: gone } }
        });
    }
    return targets.filter((target) => kept.has(target));
}

/** Idempotent both ways, so a retried press changes nothing. */
export async function setFavorite(
    userId: string,
    installedAppId: string,
    target: string,
    favorite: boolean
): Promise<void> {
    if (!favorite) {
        await prisma.placeFavorite.deleteMany({ where: { userId, installedAppId, target } });
        return;
    }
    await prisma.placeFavorite.createMany({
        data: [{ userId, installedAppId, target }],
        skipDuplicates: true
    });
}

/** Everybody's favorite of something being deleted. */
export async function dropFavoritesOf(kind: FavoriteKind, id: string): Promise<void> {
    await prisma.placeFavorite.deleteMany({ where: { target: `${kind}:${id}` } });
}
