/**
 * Whole machines in Backups: each one copied out as a file that goes wherever the
 * plan says, and put back from it. A machine keeps running while it is copied: what
 * is read is a copy of a snapshot taken for it, so its disk is one moment. One put
 * back is brought in beside the one there is, and takes its place in seconds; the
 * one there was stays, off, until somebody deletes it.
 *
 * The copy holds the machine's whole disk, so whoever protects a machine or puts one
 * back needs to be able to manage them, checked at every run.
 *
 * Server-only.
 */

import { z } from "zod";
import { vmT } from "./i18n";
import * as store from "./store";
import { join } from "node:path";
import { Readable } from "node:stream";
import { own } from "./own-permission";
import { host } from "@polaris/app-host";
import { createWriteStream } from "node:fs";
import * as machines from "./machines";
import { engineFor, VmRefusal, withEngine } from "./reach";
import { EngineError } from "./engine/types";
import type { AppHostTypes } from "@polaris/app-host";
import { findProtectable, numberMachines, type Protectable } from "./backup-store";

type SourceResource = AppHostTypes["SourceResource"];
type StagedArtifact = AppHostTypes["StagedArtifact"];
type DiscoveredTarget = AppHostTypes["DiscoveredTarget"];

export const BACKUP_KIND = "virtual-machine";

const keptSchema = z.object({
    running: z.boolean().catch(false),
    usedBytes: z.number().nullable().catch(null),
    config: z.record(z.string(), z.string()).catch({})
});

async function manages(userId: string): Promise<boolean> {
    return (await host.accessHolders.usersWithPermission(own("virtual-machines.manage"))).includes(userId);
}

/** The machine a protected thing is, for somebody who may handle it. */
async function machineOf(resource: SourceResource, userIds: readonly string[]): Promise<Protectable> {
    const { SourceUnavailableError } = host.backupsSourcesTypes;
    const t = await vmT();
    for (const userId of new Set(userIds)) if (!(await manages(userId))) throw new SourceUnavailableError(t("errors.backupNotAllowed"));
    const id = z.string().uuid().safeParse(resource.selector.split(":")[1]);
    const found = id.success ? await findProtectable(id.data) : null;
    if (!found) throw new SourceUnavailableError(t("engine.notFound"));
    return found;
}

/** What went wrong as the sentence the history of copies shows. */
async function said<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (caught) {
        const t = await vmT();
        const sentence = caught instanceof VmRefusal ? caught.message : t(caught instanceof EngineError ? `engine.${caught.code}` : "errors.generic");
        console.error("polaris: a machine was not copied or put back:", caught instanceof EngineError ? caught.code : caught instanceof Error ? caught.name : "error");
        throw new host.backupsSourcesTypes.SourceUnavailableError(sentence);
    }
}

export async function discover(ownerId: string): Promise<DiscoveredTarget[]> {
    if (!(await manages(ownerId))) return [];
    const lists = (await store.listConnections()).map(async (row) => {
        const engine = await engineFor(row);
        try {
            const names = (await engine.listInstances()).map((one) => one.name);
            const numbered = names.length > 0 ? await numberMachines(row.id, names) : [];
            return numbered.map((one) => ({
                kind: BACKUP_KIND,
                selector: host.backupsSchemas.buildSelector(BACKUP_KIND, [one.id]),
                name: one.instance,
                context: row.name,
                target: { kind: BACKUP_KIND, installedAppId: one.id }
            }));
        } finally {
            engine.close();
        }
    });
    // One that does not answer offers nothing, and costs the others nothing.
    return (await Promise.allSettled(lists)).flatMap((one) => (one.status === "fulfilled" ? one.value : []));
}

export async function resolveName(resource: SourceResource): Promise<string | null> {
    const found = await machineOf(resource, [resource.ownerId]).catch(() => null);
    if (!found) return null;
    const there = await withEngine(found.connection_id, async (engine) => (await engine.listInstances()).some((one) => one.name === found.instance)).catch(() => true);
    return there ? found.instance : null;
}

export async function produce(resource: SourceResource): Promise<StagedArtifact> {
    const { stageDir, stagedFrom } = host.backupsSourcesTypes;
    const found = await machineOf(resource, [resource.ownerId]);
    const dir = await stageDir();
    const fileName = `${found.instance}-${new Date().toISOString().replace(/[:.]/g, "-")}.tar.gz`;
    const path = join(dir, fileName);
    try {
        const kept = await said(() => machines.copyOut({ connectionId: found.connection_id, name: found.instance }, createWriteStream(path, { mode: 0o600 })));
        return await stagedFrom(dir, path, fileName, { ...kept });
    } catch (caught) {
        await (await import("node:fs/promises")).rm(dir, { recursive: true, force: true }).catch(() => {});
        throw caught;
    }
}

export async function restore(resource: SourceResource, body: ReadableStream<Uint8Array>, metadata: Record<string, unknown>, actorId: string): Promise<void> {
    const found = await machineOf(resource, [resource.ownerId, actorId]);
    const kept = keptSchema.parse(metadata);
    const file = Readable.fromWeb(body as import("node:stream/web").ReadableStream);
    await said(() => machines.putBack(actorId, { connectionId: found.connection_id, name: found.instance }, file, kept));
}

/** Clear what a copy that was cut short left on a server. */
export async function clearLeftovers(): Promise<void> {
    for (const row of await store.listConnections()) {
        await withEngine(row.id, (engine) => engine.clearBackupCopies()).catch(() => {});
    }
}
