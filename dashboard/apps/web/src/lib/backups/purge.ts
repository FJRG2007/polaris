/**
 * Deleting backups: their bytes in every destination, then their rows.
 *
 * A long history is hundreds of round trips to a NAS or a bucket, which is more
 * than a request can wait for. So asking marks the points `deleting` and answers,
 * and this carries it out behind it. The mark is what makes that safe: a point
 * that carries it no longer counts as something to restore from, and one left
 * marked by a process that died is picked up again by the sweep.
 *
 * Each destination is opened once for the whole list rather than once per copy.
 */

import { prisma } from "@polaris/db";
import { heldWork, holdWork } from "./runs";
import { sourceFor } from "./sources/registry";
import { refreshResourceCounters, RESOURCE_SELECT, toSourceResource } from "./service";
import {
    isSourceLocal,
    openDestination,
    type DestinationHandle,
    type DestinationRow
} from "./destination";

/** Points read at a time, so a long list never loads every copy at once. */
const PURGE_BATCH = 50;

/** Marked points one sweep picks up again. */
const RESUME_LIMIT = 500;

/** Each destination opened when first needed, and one that will not open not tried again. */
class OpenDestinations {
    private readonly handles = new Map<string, DestinationHandle | null>();

    public constructor(private readonly ownerId: string) {}

    public async remove(destination: DestinationRow, path: string): Promise<void> {
        let handle = this.handles.get(destination.id);
        if (handle === undefined) {
            handle = await openDestination(destination, this.ownerId).catch(() => null);
            this.handles.set(destination.id, handle);
        }
        if (!handle) return;
        try {
            await handle.remove(path);
        } catch {
            // The session may be what broke: the next copy gets a fresh one.
            this.handles.delete(destination.id);
            await handle.dispose().catch(() => undefined);
        }
    }

    public async dispose(): Promise<void> {
        for (const handle of this.handles.values()) await handle?.dispose().catch(() => undefined);
        this.handles.clear();
    }
}

/**
 * Remove points of one resource, and bring its numbers up to date whatever
 * happened on the way.
 *
 * A destination that will not answer keeps its bytes; the row goes either way,
 * because a backup somebody deleted must not come back. Only a row the database
 * would not drop stays, and it never stops the ones after it.
 */
export async function purgePoints(
    ownerId: string,
    resourceId: string,
    pointIds: readonly string[]
): Promise<void> {
    const release = holdWork(pointIds);
    const destinations = new OpenDestinations(ownerId);
    try {
        const row = await prisma.protectedResource.findFirst({
            where: { id: resourceId, ownerId },
            select: RESOURCE_SELECT
        });
        if (!row) return;
        for (let start = 0; start < pointIds.length; start += PURGE_BATCH) {
            const points = await prisma.recoveryPoint.findMany({
                where: { id: { in: pointIds.slice(start, start + PURGE_BATCH) }, resourceId },
                select: {
                    id: true,
                    copies: {
                        select: {
                            path: true,
                            destination: {
                                select: {
                                    id: true,
                                    name: true,
                                    kind: true,
                                    connectionId: true,
                                    hostId: true,
                                    basePath: true
                                }
                            }
                        }
                    }
                }
            });
            for (const point of points) {
                try {
                    for (const copy of point.copies) {
                        if (isSourceLocal(copy.destination)) {
                            await removeBesideSource(row, copy.path);
                        } else {
                            await destinations.remove(copy.destination, copy.path);
                        }
                    }
                    await prisma.recoveryPoint.deleteMany({ where: { id: point.id } });
                } catch (error) {
                    console.error("polaris: a backup could not be deleted:", error);
                }
            }
        }
    } finally {
        release();
        await destinations.dispose();
        await refreshResourceCounters(resourceId);
    }
}

async function removeBesideSource(
    row: Parameters<typeof toSourceResource>[0],
    path: string
): Promise<void> {
    try {
        const resource = toSourceResource(row);
        await sourceFor(resource.kind).removeInPlace?.(resource, path);
    } catch {
        // Same rule as a destination that will not answer.
    }
}

/** Carry out a delete behind the request that asked for it. Never rejects. */
export function startPurge(
    ownerId: string,
    resourceId: string,
    pointIds: readonly string[]
): Promise<void> {
    return purgePoints(ownerId, resourceId, pointIds).catch((error: unknown) => {
        console.error("polaris: deleting backups stopped partway:", error);
    });
}

/** Finish the deletes an earlier process was stopped in the middle of. */
export async function resumePurges(): Promise<{ resumed: number }> {
    const left = await prisma.recoveryPoint.findMany({
        where: { status: "deleting", id: { notIn: heldWork() } },
        orderBy: { id: "asc" },
        take: RESUME_LIMIT,
        select: { id: true, resourceId: true, resource: { select: { ownerId: true } } }
    });
    const byResource = new Map<string, { ownerId: string; ids: string[] }>();
    for (const point of left) {
        const group = byResource.get(point.resourceId) ?? {
            ownerId: point.resource.ownerId,
            ids: []
        };
        group.ids.push(point.id);
        byResource.set(point.resourceId, group);
    }
    for (const [resourceId, group] of byResource) {
        await startPurge(group.ownerId, resourceId, group.ids);
    }
    return { resumed: left.length };
}
