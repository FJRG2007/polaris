/**
 * Removing the copies of an instance's log archive kept on another machine
 * (`archive-copy.ts` makes them).
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { openDestination } from "@/lib/backups/destination";

/** What opening the place a copy is kept needs. */
export const ARCHIVE_PLACE = {
    id: true,
    name: true,
    kind: true,
    connectionId: true,
    hostId: true,
    basePath: true
} as const;

/**
 * Forget every copy of an instance's archive, and the files where they can be reached.
 * For an archive that ended: recovery turned off, started again, or the database deleted.
 */
export async function dropArchiveCopies(databaseId: string, ownerId: string): Promise<void> {
    const copies = await prisma.databaseArchiveCopy.findMany({
        where: { databaseId },
        select: { id: true, path: true, destinationId: true }
    });
    for (const destinationId of new Set(copies.map((one) => one.destinationId))) {
        const place = await prisma.backupDestination.findFirst({
            where: { id: destinationId, ownerId },
            select: ARCHIVE_PLACE
        });
        if (!place) continue;
        try {
            const handle = await openDestination(place, ownerId);
            try {
                for (const one of copies.filter((copy) => copy.destinationId === destinationId))
                    await handle.remove(one.path);
            } finally {
                await handle.dispose();
            }
        } catch (error) {
            console.error("polaris: old copies of a recovery history could not be removed:", error);
        }
    }
    await prisma.databaseArchiveCopy.deleteMany({
        where: { id: { in: copies.map((one) => one.id) } }
    });
    await prisma.managedDatabase.updateMany({
        where: { id: databaseId },
        data: { archiveCopiedAt: null, archiveLateAt: null }
    });
}
