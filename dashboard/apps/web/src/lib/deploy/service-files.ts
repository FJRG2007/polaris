/**
 * The files a service is given at a path inside its container.
 *
 * Kept beside its variables, in the same table under a scope of their own
 * (`file`): the key is the path and the value the contents, so a secret file is
 * sealed at rest, copied with a duplicate, compared by a sync and put back by a
 * restore point exactly as a secret variable is. Nothing that builds a
 * container's environment reads that scope.
 *
 * Server-only. Callers authorize the service first.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { decryptedValue } from "./env-values";
import { encryptSecret } from "@polaris/storage";
import type { ServiceFile } from "@polaris/deploy";
import * as restorePoints from "@/lib/restore-points/service";
import { MAX_SERVICE_FILES, type SaveServiceFile, type ServiceFileView } from "./service-files-schema";

/** The scope a service's files are stored under. */
export const FILE_SCOPE = "file";

export class ServiceFileError extends Error {
    constructor(readonly code: "gone" | "taken" | "volume" | "count" | "empty") {
        super(code);
        this.name = "ServiceFileError";
    }
}

const scoped = (applicationId: string) => ({ scopeType: FILE_SCOPE, scopeId: applicationId });

export async function listServiceFiles(applicationId: string): Promise<ServiceFileView[]> {
    const rows = await prisma.envVar.findMany({
        where: scoped(applicationId),
        orderBy: { key: "asc" }
    });
    return rows.map((row) => ({
        id: row.id,
        path: row.key,
        isSecret: row.isSecret,
        bytes: row.isSecret ? null : Buffer.byteLength(row.value ?? "", "utf8"),
        needsContent: row.isSecret && !row.encryptedValue
    }));
}

/** One file's contents, and whether reading them hands over a secret. */
export async function readServiceFile(
    applicationId: string,
    fileId: string
): Promise<{ path: string; content: string; isSecret: boolean }> {
    const row = await prisma.envVar.findFirst({ where: { id: fileId, ...scoped(applicationId) } });
    if (!row) throw new ServiceFileError("gone");
    return { path: row.key, content: decryptedValue(row) ?? "", isSecret: row.isSecret };
}

export async function saveServiceFile(input: SaveServiceFile): Promise<{ created: boolean }> {
    const where = scoped(input.applicationId);
    const existing = input.fileId
        ? await prisma.envVar.findFirst({ where: { id: input.fileId, ...where } })
        : null;
    if (input.fileId && !existing) throw new ServiceFileError("gone");
    const [taken, volume, count] = await Promise.all([
        prisma.envVar.findFirst({ where: { ...where, key: input.path }, select: { id: true } }),
        prisma.volume.findFirst({
            where: { applicationId: input.applicationId, mountPath: input.path },
            select: { id: true }
        }),
        prisma.envVar.count({ where })
    ]);
    if (taken && taken.id !== existing?.id) throw new ServiceFileError("taken");
    if (volume) throw new ServiceFileError("volume");
    if (!existing && count >= MAX_SERVICE_FILES) throw new ServiceFileError("count");
    const content = input.content ?? (existing ? decryptedValue(existing) : null);
    if (content === null) throw new ServiceFileError("empty");

    await restorePoints.capture("env", restorePoints.restoreKeys.env(FILE_SCOPE, input.applicationId));
    const blob = input.isSecret ? encryptSecret(content, loadEnv().POLARIS_MASTER_KEY) : null;
    const data = {
        key: input.path,
        isSecret: input.isSecret,
        value: blob ? null : content,
        encryptedValue: blob?.ciphertext ?? null,
        valueNonce: blob?.nonce ?? null,
        valueKeyId: blob?.keyId ?? null
    };
    try {
        if (existing) await prisma.envVar.update({ where: { id: existing.id }, data });
        else await prisma.envVar.create({ data: { ...where, ...data } });
    } catch (error) {
        // Somebody else added the same path in the meantime.
        if ((error as { code?: string }).code === "P2002") throw new ServiceFileError("taken");
        throw error;
    }
    return { created: !existing };
}

export async function deleteServiceFile(applicationId: string, fileId: string): Promise<string> {
    const row = await prisma.envVar.findFirst({
        where: { id: fileId, ...scoped(applicationId) },
        select: { id: true, key: true }
    });
    if (!row) throw new ServiceFileError("gone");
    await restorePoints.capture("env", restorePoints.restoreKeys.env(FILE_SCOPE, applicationId));
    await prisma.envVar.delete({ where: { id: row.id } });
    return row.key;
}

/**
 * The files a release starts with. One whose contents did not come with a copy
 * stops the deploy by name: an app started on an empty configuration fails in
 * ways that say nothing about the file.
 */
export async function filesForPlan(applicationId: string): Promise<ServiceFile[]> {
    const rows = await prisma.envVar.findMany({
        where: scoped(applicationId),
        orderBy: { key: "asc" }
    });
    return rows.map((row) => {
        const content = decryptedValue(row);
        if (content === null)
            throw new Error(
                `The file ${row.key} has no contents yet. Open it under Variables, add them, and deploy again.`
            );
        return { path: row.key, content };
    });
}
