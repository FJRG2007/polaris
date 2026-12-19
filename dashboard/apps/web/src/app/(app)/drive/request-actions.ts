"use server";

/**
 * File-request server actions. Creating and revoking a request are metadata
 * mutations, so they live in Server Actions; the anonymous byte-receiving upload
 * path is a public Route Handler. Every action re-resolves the session and
 * re-validates its input with the shared Zod schema before touching the database.
 */

import { z } from "zod";
import { getTranslations } from "@/lib/i18n/request";
import { cookies } from "next/headers";
import { loadEnv } from "@polaris/config";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { sharingBaseUrl } from "@/lib/domain-service";
import { deleteDriveEntryIfPresent, isMissingError } from "@/lib/drive-delete";
import * as dropPoints from "@/lib/file-request-service";
import { ensureShareReachability } from "@/lib/public-reach";
import { clientIp, hashForLog } from "@/lib/request-context";
import { invalidateFolderSizes } from "@/lib/drive-folder-size";
import { forgetItemSizes } from "@/lib/drive/limits-service";
import type { StorageDriver } from "@polaris/storage";
import { rateLimit, resetRateLimit } from "@/lib/rate-limit-service";
import { assertLinkAllowed } from "@/lib/external-sharing";
import { sharingRefusal } from "@/lib/external-sharing-message";
import { getDriverForConnection, SmbShareRequiredError } from "@/lib/storage-service";
import { authorizeDrive, DriveAccessError, DriveLockedError } from "@/lib/drive-authz";
import * as core from "@polaris/core";
import {
    cidrOrIp,
    createFileRequestSchema,
    normalizeRelPath,
    randomDropPointName
} from "@polaris/core";

/** The shared base folder every drop point's own folder is grouped under. */
const DROP_POINTS_BASE = "Drop Points";

/** Turn a drop-point title into a safe, readable folder name. */
function folderNameFromTitle(title: string): string {
    const cleaned = title
        .replace(/[\\/:*?"<>|\x00-\x1f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    return cleaned.slice(0, 80) || "Drop point";
}

/** Whether a path exists on a driver (stat succeeds). */
async function pathExists(driver: StorageDriver, path: string): Promise<boolean> {
    try {
        await driver.stat(path);
        return true;
    } catch {
        return false;
    }
}

/**
 * Create the drop point's own folder under a shared "Drop Points" base on the
 * destination connection, and return its normalized path. Every drop point
 * collects into its own folder, so uploads never mix and are easy to find. The
 * chosen destination acts as the parent; a name collision gets a numeric suffix.
 */
async function prepareDropPointFolder(
    userId: string,
    connectionId: string,
    parentPath: string,
    title: string
): Promise<string> {
    const parent = normalizeRelPath(parentPath);
    await authorizeDrive(userId, connectionId, parent, "write");
    const base = normalizeRelPath(parent ? `${parent}/${DROP_POINTS_BASE}` : DROP_POINTS_BASE);
    const driver = await getDriverForConnection(connectionId);
    try {
        try {
            await driver.mkdir(base);
        } catch {
            // The base folder already exists (or the backend creates parents
            // implicitly); either way it is ready to hold the drop-point folder.
        }
        const wanted = folderNameFromTitle(title);
        let name = wanted;
        for (
            let index = 2;
            index < 1000 && (await pathExists(driver, normalizeRelPath(`${base}/${name}`)));
            index++
        ) {
            name = `${wanted} (${index})`;
        }
        const finalPath = normalizeRelPath(`${base}/${name}`);
        await driver.mkdir(finalPath);
        await invalidateFolderSizes(connectionId, finalPath);
        return finalPath;
    } finally {
        await driver.dispose();
    }
}

/** Create a file request and return the absolute link to hand out (once). */
export async function createFileRequestAction(
    input: unknown
): Promise<{ url?: string; error?: string }> {
    const user = await requirePermission("requests.create");
    const parsed = createFileRequestSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("drive"))("errors.invalidRequest")
        };

    // The owning organization's external sharing level comes first, before a
    // folder is made for a drop point it would then refuse.
    try {
        await assertLinkAllowed(parsed.data.destinationConnectionId, {
            requireLogin: parsed.data.requireLogin,
            allowedUsers: JSON.stringify(parsed.data.allowedUsers)
        });
    } catch (caught) {
        const refusal = await sharingRefusal(caught);
        if (refusal) return { error: refusal };
        throw caught;
    }

    // A blank title gets a generated name; resolve it once so the drop point's
    // folder and its stored title match.
    const title = (parsed.data.title ?? "").trim() || randomDropPointName();

    // Give the drop point its own folder under a shared "Drop Points" base on the
    // destination, so uploads are organized per drop point rather than mixed in.
    let destinationPath: string;
    try {
        destinationPath = await prepareDropPointFolder(
            user.id,
            parsed.data.destinationConnectionId,
            parsed.data.destinationPath,
            title
        );
    } catch (caught) {
        if (caught instanceof DriveAccessError)
            return { error: (await getTranslations("drive"))("errors.collectDenied") };
        if (caught instanceof DriveLockedError)
            return { error: (await getTranslations("drive"))("errors.folderLocked") };
        if (caught instanceof SmbShareRequiredError)
            return { error: (await getTranslations("drive"))("errors.shareFirst") };
        return {
            error:
                caught instanceof Error
                    ? caught.message
                    : (await getTranslations("drive"))("errors.prepareFailed")
        };
    }

    const { id, token } = await dropPoints.createFileRequest(user.id, {
        ...parsed.data,
        title,
        destinationPath
    });
    await recordAudit({
        actorId: user.id,
        action: "request.create",
        targetType: "fileRequest",
        targetId: id,
        metadata: {
            destinationConnectionId: parsed.data.destinationConnectionId,
            destinationPath,
            requireLogin: parsed.data.requireLogin
        }
    });
    // Behind NAT with no public domain, raise a Cloudflare tunnel so the link works.
    await ensureShareReachability();
    revalidatePath("/drive/drop-points");
    return { url: `${await sharingBaseUrl()}/r/${token}` };
}

/** Validated shape of an edit to a drop point's guardrails (owner-only). */
const updateDropPointSchema = z
    .object({
        title: z.string().trim().min(1).max(200).optional(),
        instructions: z.string().trim().max(2000).nullable().optional(),
        requireLogin: z.boolean().optional(),
        password: z.string().nullable().optional(),
        maxSizeBytes: z.number().int().positive().optional(),
        minSizeBytes: z.number().int().nonnegative().nullable().optional(),
        maxFiles: z.number().int().positive().nullable().optional(),
        allowedExtensions: z.array(z.string().trim().toLowerCase()).optional(),
        deniedExtensions: z.array(z.string().trim().toLowerCase()).optional(),
        allowedMimeTypes: z.array(z.string().trim()).optional(),
        allowedCidrs: z.array(cidrOrIp).optional(),
        allowedCountries: z
            .array(
                z
                    .string()
                    .trim()
                    .toUpperCase()
                    .regex(/^[A-Z]{2}$/)
            )
            .optional(),
        allowedContinents: z
            .array(
                z
                    .string()
                    .trim()
                    .toUpperCase()
                    .regex(/^[A-Z]{2}$/)
            )
            .optional(),
        allowedUsers: z
            .array(z.string().trim().toLowerCase())
            .transform((values) =>
                Array.from(new Set(values.map((value) => value.replace(/^@+/, "")).filter(Boolean)))
            )
            .optional(),
        startsAt: z.string().nullable().optional(),
        /** The weekly window, `null` for any time, `undefined` to keep it. */
        schedule: core.linkScheduleSchema.nullable().optional(),
        allowUploaderDelete: z.boolean().optional(),
        allowOverwrite: z.boolean().optional(),
        uploaderDeleteWindowSeconds: z.number().int().nonnegative().nullable().optional(),
        expiresAt: z.string().nullable().optional()
    })
    .refine(
        (value) =>
            value.minSizeBytes == null ||
            value.maxSizeBytes === undefined ||
            value.minSizeBytes <= value.maxSizeBytes,
        { message: "errors.minOverMax", path: ["minSizeBytes"] }
    )
    .refine(
        (value) =>
            !value.startsAt ||
            !value.expiresAt ||
            new Date(value.startsAt) < new Date(value.expiresAt),
        { message: "errors.startAfterExpiry", path: ["startsAt"] }
    );

/** Update a drop point's limits/config. Owner-scoped; destination folder stays fixed. */
export async function updateFileRequestAction(
    requestId: string,
    input: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("requests.create");
    const parsed = updateDropPointSchema.safeParse(input);
    if (!parsed.success) {
        // The two cross-field rules above carry a catalog key rather than a sentence,
        // since the schema is built once for every reader.
        const t = await getTranslations("drive");
        const message = parsed.error.issues[0]?.message;
        return {
            error:
                message === "errors.minOverMax" || message === "errors.startAfterExpiry"
                    ? t(message)
                    : (message ?? t("errors.invalidChanges"))
        };
    }

    const { expiresAt, startsAt, ...rest } = parsed.data;
    try {
        await dropPoints.updateFileRequest(user.id, requestId, {
            ...rest,
            // A date string sets the time, `null` clears it, `undefined` leaves it.
            startsAt: startsAt === undefined ? undefined : startsAt ? new Date(startsAt) : null,
            expiresAt: expiresAt === undefined ? undefined : expiresAt ? new Date(expiresAt) : null
        });
    } catch (caught) {
        const refusal = await sharingRefusal(caught);
        if (refusal) return { error: refusal };
        throw caught;
    }
    await recordAudit({
        actorId: user.id,
        action: "request.update",
        targetType: "fileRequest",
        targetId: requestId
    });
    revalidatePath("/drive/drop-points");
    revalidatePath(`/drive/drop-points/${requestId}`);
    return {};
}

/** Reopen a closed drop point the caller owns so it accepts uploads again. Owner-scoped. */
export async function reopenFileRequestAction(requestId: string): Promise<void> {
    const user = await requirePermission("requests.create");
    await dropPoints.reopenFileRequest(user.id, requestId);
    await recordAudit({
        actorId: user.id,
        action: "request.reopen",
        targetType: "fileRequest",
        targetId: requestId
    });
    revalidatePath("/drive/drop-points");
    revalidatePath(`/drive/drop-points/${requestId}`);
}

/**
 * Public action: verify a drop point's PIN and, on success, set an unforgeable
 * httpOnly cookie so the upload page and route skip the prompt. Rate-limited per
 * request + IP to throttle guessing; the failure message is generic.
 */
export async function unlockFileRequestAction(
    token: string,
    password: string
): Promise<{ error?: string }> {
    const request = await dropPoints.resolveFileRequestByToken(token);
    if (!request) return { error: (await getTranslations("drive"))("errors.linkUnavailable") };
    if (!dropPoints.fileRequestUsability(request).ok)
        return { error: (await getTranslations("drive"))("errors.linkGone") };

    const limitKey = `drop-unlock:${request.id}:${hashForLog(await clientIp()) ?? "unknown"}`;
    if (!(await rateLimit(limitKey, 10, 15 * 60 * 1000)).ok) {
        return { error: (await getTranslations("drive"))("errors.tooManyAttempts") };
    }

    if (!(await dropPoints.verifyFileRequestPassword(request.passwordHash, password))) {
        return { error: (await getTranslations("drive"))("errors.wrongPin") };
    }
    await resetRateLimit(limitKey);

    const env = loadEnv();
    const store = await cookies();
    store.set(
        dropPoints.fileRequestUnlockCookie(request.id),
        dropPoints.signFileRequestUnlock(request.id, request.passwordHash, env.POLARIS_AUTH_SECRET),
        {
            httpOnly: true,
            sameSite: "lax",
            secure: env.POLARIS_SECURE_COOKIES,
            path: "/",
            maxAge: 60 * 60 * 12
        }
    );
    return {};
}

/** Revoke a file request the caller owns. Owner-scoped, so IDOR is impossible. */
export async function revokeFileRequestAction(requestId: string): Promise<void> {
    const user = await requirePermission("requests.create");
    await dropPoints.revokeFileRequest(user.id, requestId);
    await recordAudit({
        actorId: user.id,
        action: "request.revoke",
        targetType: "fileRequest",
        targetId: requestId
    });
    revalidatePath("/drive/drop-points");
    revalidatePath(`/drive/drop-points/${requestId}`);
}

/**
 * Delete a drop point, and optionally the folder it collected into.
 *
 * The folder goes first. A drop point gets its own folder when it is created, so
 * removing both is the usual intent - but if the storage is unreachable, or the
 * caller may no longer write there, the whole thing is called off with nothing
 * destroyed rather than leaving files nobody can find from a drop point that no
 * longer exists. A folder already gone by other means is not an obstacle: the end
 * state it was asked for is the one that is already true.
 */
export async function deleteFileRequestAction(
    requestId: string,
    deleteFolder: boolean
): Promise<{ error?: string }> {
    const user = await requirePermission("requests.create");
    const result = await removeFileRequest(
        user.id,
        String(requestId),
        Boolean(deleteFolder),
        false
    );
    if (!result.error) revalidatePath("/drive/drop-points");
    return result;
}

/** The most drop points one bulk delete takes. More than anybody selects by
 *  hand, and a bound on how long one request may hold the server. */
const BULK_DELETE_MAX = 500;

const bulkDeleteSchema = z.object({
    requestIds: z.array(z.string().uuid()).min(1).max(BULK_DELETE_MAX),
    deleteFolders: z.boolean()
});

/**
 * Delete several drop points at once, with or without their folders.
 *
 * One at a time on the server, each with exactly the rules a single delete
 * has: the folder goes first and a refusal keeps that drop point, a folder
 * already gone is not a refusal. A drop point that collects into the
 * connection's own root has no folder of its own, so for those the choice is
 * simply not applied rather than refused - the dialog says as much. What could
 * not be deleted comes back by id with its reason, and the rest are gone.
 */
export async function deleteFileRequestsAction(
    requestIds: string[],
    deleteFolders: boolean
): Promise<{ deleted: string[]; failed: { id: string; error: string }[]; error?: string }> {
    const user = await requirePermission("requests.create");
    const parsed = bulkDeleteSchema.safeParse({ requestIds, deleteFolders });
    if (!parsed.success) {
        return {
            deleted: [],
            failed: [],
            error: (await getTranslations("drive"))("errors.dropPointGone")
        };
    }
    const deleted: string[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const id of new Set(parsed.data.requestIds)) {
        const result = await removeFileRequest(user.id, id, parsed.data.deleteFolders, true);
        if (result.error) failed.push({ id, error: result.error });
        else deleted.push(id);
    }
    if (deleted.length > 0) revalidatePath("/drive/drop-points");
    return { deleted, failed };
}

/**
 * Delete one drop point the user owns, and its folder when asked.
 *
 * @param skipRootFolder - For a bulk delete: a drop point with no folder of its
 *     own is deleted without one instead of being refused.
 */
async function removeFileRequest(
    userId: string,
    requestId: string,
    deleteFolder: boolean,
    skipRootFolder: boolean
): Promise<{ error?: string }> {
    const request = await dropPoints.getFileRequestForOwner(userId, requestId);
    if (!request) return { error: (await getTranslations("drive"))("errors.dropPointGone") };
    const ownFolder = normalizeRelPath(request.destinationPath) !== "";
    if (skipRootFolder && !ownFolder) deleteFolder = false;

    if (deleteFolder) {
        // The drop point collects into the connection's own root, so there is no
        // folder of its own to remove - only every other folder on the connection,
        // which is not what the choice offered. Answered here rather than from the
        // refusal the delete would raise, which a read-only backend raises too.
        if (normalizeRelPath(request.destinationPath) === "") {
            return {
                error: (await getTranslations("drive"))("errors.wholeConnection")
            };
        }
        try {
            await authorizeDrive(
                userId,
                request.destinationConnectionId,
                request.destinationPath,
                "write"
            );
            const driver = await getDriverForConnection(request.destinationConnectionId);
            try {
                // Already gone is what was asked for: most often its owner deleted
                // the folder before deleting the drop point.
                await deleteDriveEntryIfPresent(driver, request.destinationPath);
                await forgetItemSizes(
                    request.destinationConnectionId,
                    normalizeRelPath(request.destinationPath)
                ).catch(() => undefined);
            } finally {
                await driver.dispose();
            }
            await invalidateFolderSizes(request.destinationConnectionId, request.destinationPath);
        } catch (caught) {
            if (caught instanceof DriveAccessError)
                return { error: (await getTranslations("drive"))("errors.folderDeleteDenied") };
            if (caught instanceof DriveLockedError)
                return { error: (await getTranslations("drive"))("errors.folderLocked") };
            if (!isMissingError(caught)) {
                return {
                    error:
                        caught instanceof Error
                            ? (await getTranslations("drive"))("errors.folderDeleteReason", {
                                  reason: caught.message
                              })
                            : (await getTranslations("drive"))("errors.folderDeleteFailed")
                };
            }
        }
    }

    if (!(await dropPoints.deleteFileRequestForOwner(userId, requestId))) {
        return { error: (await getTranslations("drive"))("errors.dropPointGone") };
    }
    await recordAudit({
        actorId: userId,
        action: "request.delete",
        targetType: "fileRequest",
        targetId: requestId,
        metadata: {
            destinationConnectionId: request.destinationConnectionId,
            destinationPath: request.destinationPath,
            folderDeleted: deleteFolder
        }
    });
    return {};
}

/** Delete a collected file. Owner-scoped: only the drop point's owner may call it. */
export async function deleteSubmissionAction(
    requestId: string,
    submissionId: string
): Promise<{ error?: string }> {
    const user = await requirePermission("requests.create");
    const ok = await dropPoints.deleteSubmissionForOwner(user.id, requestId, submissionId);
    if (!ok) return { error: (await getTranslations("drive"))("errors.fileGone") };
    await recordAudit({
        actorId: user.id,
        action: "request.submission.delete",
        targetType: "fileRequest",
        targetId: requestId,
        metadata: { submissionId }
    });
    revalidatePath(`/drive/drop-points/${requestId}`);
    return {};
}

/** Fields a drop-point config template may carry (guardrails only; no destination). */
const templateConfigSchema = z
    .object({
        instructions: z.string().optional(),
        allowedExtensions: z.array(z.string()).optional(),
        deniedExtensions: z.array(z.string()).optional(),
        allowedMimeTypes: z.array(z.string()).optional(),
        minSizeBytes: z.number().int().nonnegative().optional(),
        maxSizeBytes: z.number().int().positive().optional(),
        maxFiles: z.number().int().positive().optional(),
        requireLogin: z.boolean().optional(),
        allowedUsers: z.array(z.string()).optional(),
        allowedCidrs: z.array(cidrOrIp).optional(),
        allowedCountries: z
            .array(
                z
                    .string()
                    .trim()
                    .toUpperCase()
                    .regex(/^[A-Z]{2}$/)
            )
            .optional(),
        allowedContinents: z
            .array(
                z
                    .string()
                    .trim()
                    .toUpperCase()
                    .regex(/^[A-Z]{2}$/)
            )
            .optional(),
        allowUploaderDelete: z.boolean().optional(),
        allowOverwrite: z.boolean().optional(),
        uploaderDeleteWindowSeconds: z.number().int().nonnegative().nullable().optional()
    })
    .strip();

/** Save a reusable drop-point config template for the caller. */
export async function saveDropPointTemplateAction(
    name: string,
    config: unknown
): Promise<{ id?: string; error?: string }> {
    const user = await requirePermission("requests.create");
    const trimmed = name.trim();
    if (!trimmed) return { error: (await getTranslations("drive"))("errors.templateName") };
    const parsed = templateConfigSchema.safeParse(config);
    if (!parsed.success)
        return { error: (await getTranslations("drive"))("errors.templateInvalid") };
    const { id } = await dropPoints.createTemplate(
        user.id,
        trimmed.slice(0, 120),
        JSON.stringify(parsed.data)
    );
    revalidatePath("/drive/drop-points");
    return { id };
}

/** List the caller's saved templates (config is a JSON string of guardrails). */
export async function listDropPointTemplatesAction(): Promise<
    { id: string; name: string; config: string; createdAt: string }[]
> {
    const user = await requirePermission("requests.create");
    const rows = await dropPoints.listTemplates(user.id);
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        config: row.config,
        createdAt: row.createdAt.toISOString()
    }));
}

/** Delete one of the caller's templates. Owner-scoped and idempotent. */
export async function deleteDropPointTemplateAction(id: string): Promise<void> {
    const user = await requirePermission("requests.create");
    await dropPoints.deleteTemplate(user.id, id);
    revalidatePath("/drive/drop-points");
}
