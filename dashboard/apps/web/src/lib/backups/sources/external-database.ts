/**
 * A database saved in Databases that Polaris does not run: somebody's own
 * server, reached directly or through SSH.
 *
 * It is read as the person who saved it reads it, so a copy taken at night goes
 * through the same checks as opening it by hand. The work is
 * `lib/database-ops/saved`; what is here is how Backups lists it, names it and
 * puts a copy back.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import { rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { buildSelector } from "../schemas";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { copyBeforeRestore } from "./before-restore";
import { SourceUnavailableError, stageDir, type BackupSource, type SourceResource } from "./types";

function connectionOf(resource: SourceResource): string {
    const id = resource.selector.split(":")[1];
    if (!id) throw new SourceUnavailableError("This database's id is missing from its record");
    return id;
}

export const externalDatabaseSource: BackupSource = {
    kind: "external-database",

    async discover(ownerId) {
        // One that points at a database Polaris runs is offered as that
        // database, so the same data is never listed twice.
        const rows = await prisma.dataConnection.findMany({
            where: { ownerId, managedDatabaseId: null },
            select: { id: true, name: true, host: true, database: true },
            orderBy: { name: "asc" },
            take: 500
        });
        return rows.map((row) => ({
            kind: "external-database" as const,
            selector: buildSelector("external-database", [row.id]),
            name: row.name,
            context: [row.host, row.database].filter(Boolean).join(" / "),
            target: { kind: "external-database", connectionId: row.id }
        }));
    },

    async resolveName(resource) {
        const row = await prisma.dataConnection.findFirst({
            where: { id: connectionOf(resource), ownerId: resource.ownerId },
            select: { name: true }
        });
        return row?.name ?? null;
    },

    async produce(resource, hooks) {
        const { dumpSaved } = await import("@/lib/database-ops/saved");
        return dumpSaved(resource.ownerId, connectionOf(resource), {
            progress: (bytes) => hooks?.onBytes(bytes)
        });
    },

    async restore(resource, body, metadata, actorId) {
        const { restoreSaved, writeRefusal } = await import("@/lib/database-ops/saved");
        const id = connectionOf(resource);
        const row = await prisma.dataConnection.findFirst({
            where: { id, ownerId: resource.ownerId },
            select: { name: true, engine: true, readOnly: true }
        });
        if (!row) throw new SourceUnavailableError("That connection is not there any more.");
        // Before the safety copy: a refusal should not cost one.
        const refusal = writeRefusal(row);
        if (refusal) throw new SourceUnavailableError(refusal);
        await copyBeforeRestore(resource.id, actorId);

        const dir = await stageDir();
        const path = join(dir, "restore");
        try {
            await pipeline(
                Readable.fromWeb(body as import("node:stream/web").ReadableStream),
                createWriteStream(path)
            );
            await restoreSaved(resource.ownerId, id, {
                path,
                engine: typeof metadata.engine === "string" ? metadata.engine : row.engine,
                version: typeof metadata.version === "string" ? metadata.version : "",
                ...(typeof metadata.database === "string" ? { database: metadata.database } : {})
            });
        } finally {
            await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
    }
};
