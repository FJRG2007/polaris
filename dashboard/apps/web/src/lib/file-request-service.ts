/**
 * File-request service. A file request is the inverse of a share: it hands out a
 * URL that lets people upload into a chosen folder, with or without an account.
 * Because the upload endpoint can be anonymous, every limit (type, size, count,
 * IP, expiry) is a security control enforced here server-side on each upload -
 * the public page never trusts the client to honor its own constraints. The raw
 * token lives only in the URL returned once at creation; the database stores its
 * hash, so a dump yields no working links.
 */

import {
    assertLinkAllowed,
    connectionGovernor,
    linkAudienceOf,
    SharingBlockedError
} from "@/lib/external-sharing";
import { sharingLevelAllows } from "@polaris/core";
import { prisma } from "@polaris/db";
import { createHash } from "node:crypto";
import type { CreateFileRequestInput } from "@polaris/core";
import { getDriverForConnection } from "@/lib/storage-service";
import { generateToken, hashToken } from "@polaris/core/tokens";
import { invalidateFolderSizes } from "@/lib/drive-folder-size";
import { hashLinkPassword, verifyLinkPassword } from "@polaris/core/link-password";
import { normalizeRelPath, randomDropPointName } from "@polaris/core";
import {
    checkLink,
    linkUsability,
    parseStringList,
    sessionLinkViewer,
    signMarker,
    signUnlock,
    unlockCookieName,
    verifyMarker,
    verifyUnlock,
    type LinkCheck,
    type LinkSchedule,
    type LinkUsability,
    type LinkViewerSource
} from "@/lib/link-guards";

/** The unlock-cookie namespace drop points are signed under. */
const DROP_LINK_SCOPE = "drop";

/** A file request as needed by the public upload path. */
export type FileRequestRecord = Awaited<ReturnType<typeof resolveFileRequestByToken>>;

/** Why a file request cannot currently accept uploads, or `ok`. A drop point has
 *  no use cap on the row, so the `exhausted` verdict never comes back from one. */
export type FileRequestUsability = LinkUsability;

/** Create a file request and return the one-time raw token to embed in the link. */
export async function createFileRequest(
    ownerId: string,
    input: CreateFileRequestInput
): Promise<{ id: string; token: string }> {
    // The owning organization's external sharing level, asked in the service so
    // every way of making a drop point meets it.
    await assertLinkAllowed(input.destinationConnectionId, {
        requireLogin: input.requireLogin,
        allowedUsers: JSON.stringify(input.allowedUsers)
    });
    const token = generateToken();
    const request = await prisma.fileRequest.create({
        data: {
            ownerId,
            tokenHash: hashToken(token),
            title: input.title?.trim() || randomDropPointName(),
            instructions: input.instructions ?? null,
            destinationConnectionId: input.destinationConnectionId,
            destinationPath: normalizeRelPath(input.destinationPath),
            requireLogin: input.requireLogin,
            passwordHash: input.password ? await hashLinkPassword(input.password) : null,
            maxSizeBytes: BigInt(input.maxSizeBytes),
            minSizeBytes: input.minSizeBytes !== undefined ? BigInt(input.minSizeBytes) : null,
            maxFiles: input.maxFiles ?? null,
            allowedExtensions: JSON.stringify(input.allowedExtensions),
            deniedExtensions: JSON.stringify(input.deniedExtensions),
            allowedMimeTypes: JSON.stringify(input.allowedMimeTypes),
            allowedCidrs: JSON.stringify(input.allowedCidrs),
            allowedCountries: JSON.stringify(input.allowedCountries),
            allowedContinents: JSON.stringify(input.allowedContinents),
            allowedUsers: JSON.stringify(input.allowedUsers),
            startsAt: input.startsAt ?? null,
            linkSchedule: input.schedule ? JSON.stringify(input.schedule) : "",
            allowUploaderDelete: input.allowUploaderDelete,
            allowOverwrite: input.allowOverwrite,
            uploaderDeleteWindowSeconds: input.uploaderDeleteWindowSeconds ?? null,
            expiresAt: input.expiresAt ?? null
        },
        select: { id: true }
    });
    return { id: request.id, token };
}

/** One drop point owned by the user, with the full config the detail/edit view needs. */
export async function getFileRequestForOwner(ownerId: string, requestId: string) {
    return prisma.fileRequest.findFirst({
        where: { id: requestId, ownerId },
        select: {
            id: true,
            title: true,
            instructions: true,
            destinationConnectionId: true,
            destinationPath: true,
            requireLogin: true,
            passwordHash: true,
            maxSizeBytes: true,
            minSizeBytes: true,
            maxFiles: true,
            allowedExtensions: true,
            deniedExtensions: true,
            allowedMimeTypes: true,
            allowedCidrs: true,
            allowedCountries: true,
            allowedContinents: true,
            allowedUsers: true,
            startsAt: true,
            linkSchedule: true,
            allowUploaderDelete: true,
            allowOverwrite: true,
            uploaderDeleteWindowSeconds: true,
            expiresAt: true,
            revokedAt: true,
            createdAt: true,
            destination: { select: { name: true } },
            _count: { select: { submissions: true } }
        }
    });
}

/** Files collected by one drop point (owner-scoped), newest first. Doubles as its activity log. */
export async function listSubmissionsForRequest(ownerId: string, requestId: string, limit = 200) {
    const owns = await prisma.fileRequest.count({ where: { id: requestId, ownerId } });
    if (owns === 0) return [];
    return prisma.fileRequestSubmission.findMany({
        where: { requestId },
        orderBy: { at: "desc" },
        take: limit,
        select: {
            id: true,
            fileName: true,
            size: true,
            storedPath: true,
            status: true,
            at: true,
            submittedByUserId: true
        }
    });
}

/** Fields a drop point's owner may change after creation. Only defined fields apply. */
export interface UpdateFileRequestInput {
    title?: string;
    instructions?: string | null;
    requireLogin?: boolean;
    /** New PIN, `null` to clear it, or `undefined` to keep the current one. */
    password?: string | null;
    maxSizeBytes?: number;
    /** New minimum, `null` to clear it, or `undefined` to keep the current one. */
    minSizeBytes?: number | null;
    maxFiles?: number | null;
    allowedExtensions?: string[];
    deniedExtensions?: string[];
    allowedMimeTypes?: string[];
    allowedCidrs?: string[];
    allowedCountries?: string[];
    allowedContinents?: string[];
    allowedUsers?: string[];
    /** New start time, `null` to clear it, or `undefined` to keep it. */
    startsAt?: Date | null;
    /** New weekly window, `null` for any time, or `undefined` to keep it. */
    schedule?: LinkSchedule | null;
    allowUploaderDelete?: boolean;
    allowOverwrite?: boolean;
    /** New window (seconds), `null` to clear it, or `undefined` to keep it. */
    uploaderDeleteWindowSeconds?: number | null;
    expiresAt?: Date | null;
}

/** Update a drop point's guardrails/config. Owner-scoped; only the given fields change. */
export async function updateFileRequest(
    ownerId: string,
    requestId: string,
    input: UpdateFileRequestInput
): Promise<void> {
    // What the edit would leave behind has to be something the organization that
    // owns the destination lets through; closing the point is always allowed.
    const current = await prisma.fileRequest.findFirst({
        where: { id: requestId, ownerId },
        select: { destinationConnectionId: true, requireLogin: true, allowedUsers: true }
    });
    if (current) {
        const governor = await connectionGovernor(current.destinationConnectionId);
        const audience = linkAudienceOf({
            requireLogin: input.requireLogin ?? current.requireLogin,
            allowedUsers:
                input.allowedUsers === undefined
                    ? current.allowedUsers
                    : JSON.stringify(input.allowedUsers)
        });
        if (governor && !sharingLevelAllows(governor.level, audience)) {
            throw new SharingBlockedError(governor.level, audience);
        }
    }
    const data: Record<string, unknown> = {};
    if (input.title !== undefined) data.title = input.title;
    if (input.instructions !== undefined) data.instructions = input.instructions;
    if (input.requireLogin !== undefined) data.requireLogin = input.requireLogin;
    if (input.password !== undefined) {
        data.passwordHash = input.password ? await hashLinkPassword(input.password) : null;
    }
    if (input.maxSizeBytes !== undefined) data.maxSizeBytes = BigInt(input.maxSizeBytes);
    if (input.minSizeBytes !== undefined) {
        data.minSizeBytes = input.minSizeBytes === null ? null : BigInt(input.minSizeBytes);
    }
    if (input.maxFiles !== undefined) data.maxFiles = input.maxFiles;
    if (input.allowedExtensions !== undefined)
        data.allowedExtensions = JSON.stringify(input.allowedExtensions);
    if (input.deniedExtensions !== undefined)
        data.deniedExtensions = JSON.stringify(input.deniedExtensions);
    if (input.allowedMimeTypes !== undefined)
        data.allowedMimeTypes = JSON.stringify(input.allowedMimeTypes);
    if (input.allowedCidrs !== undefined) data.allowedCidrs = JSON.stringify(input.allowedCidrs);
    if (input.allowedCountries !== undefined)
        data.allowedCountries = JSON.stringify(input.allowedCountries);
    if (input.allowedContinents !== undefined)
        data.allowedContinents = JSON.stringify(input.allowedContinents);
    if (input.allowedUsers !== undefined) data.allowedUsers = JSON.stringify(input.allowedUsers);
    if (input.startsAt !== undefined) data.startsAt = input.startsAt;
    if (input.schedule !== undefined) {
        data.linkSchedule = input.schedule ? JSON.stringify(input.schedule) : "";
    }
    if (input.allowUploaderDelete !== undefined)
        data.allowUploaderDelete = input.allowUploaderDelete;
    if (input.allowOverwrite !== undefined) data.allowOverwrite = input.allowOverwrite;
    if (input.uploaderDeleteWindowSeconds !== undefined) {
        data.uploaderDeleteWindowSeconds = input.uploaderDeleteWindowSeconds;
    }
    if (input.expiresAt !== undefined) data.expiresAt = input.expiresAt;
    await prisma.fileRequest.updateMany({ where: { id: requestId, ownerId }, data });
}

/**
 * Reopen a closed drop point so it accepts uploads again. Clears the revoked mark
 * and, if the expiry has already elapsed, clears it too so the point is genuinely
 * open (the owner can set a fresh expiry from the edit form). Owner-scoped.
 */
export async function reopenFileRequest(ownerId: string, requestId: string): Promise<void> {
    const request = await prisma.fileRequest.findFirst({
        where: { id: requestId, ownerId },
        select: { expiresAt: true }
    });
    if (!request) return;
    const expired = request.expiresAt !== null && request.expiresAt.getTime() <= Date.now();
    await prisma.fileRequest.updateMany({
        where: { id: requestId, ownerId },
        data: { revokedAt: null, ...(expired ? { expiresAt: null } : {}) }
    });
}

/** Every file request owned by a user, with its destination name, newest first. */
export async function listFileRequestsForOwner(ownerId: string) {
    return prisma.fileRequest.findMany({
        where: { ownerId },
        orderBy: { createdAt: "desc" },
        select: {
            id: true,
            title: true,
            destinationPath: true,
            requireLogin: true,
            maxFiles: true,
            startsAt: true,
            expiresAt: true,
            revokedAt: true,
            createdAt: true,
            destination: { select: { name: true } },
            _count: { select: { submissions: true } }
        }
    });
}

/** Revoke a file request owned by the user. Idempotent; scoped so IDOR is impossible. */
export async function revokeFileRequest(ownerId: string, requestId: string): Promise<void> {
    await prisma.fileRequest.updateMany({
        where: { id: requestId, ownerId, revokedAt: null },
        data: { revokedAt: new Date() }
    });
}

/**
 * Delete a drop point the caller owns. Its submissions and visits go with it (both
 * cascade), and the folder on the storage connection does not: what to do with the
 * files is the caller's decision, made before this is called, because it is the
 * only half that cannot be undone.
 */
export async function deleteFileRequestForOwner(
    ownerId: string,
    requestId: string
): Promise<boolean> {
    const removed = await prisma.fileRequest.deleteMany({ where: { id: requestId, ownerId } });
    return removed.count > 0;
}

/** Resolve a file request by its raw token (looked up by hash), or null. */
export async function resolveFileRequestByToken(token: string) {
    return prisma.fileRequest.findUnique({
        where: { tokenHash: hashToken(token) },
        select: {
            id: true,
            ownerId: true,
            title: true,
            instructions: true,
            destinationConnectionId: true,
            destinationPath: true,
            requireLogin: true,
            passwordHash: true,
            maxSizeBytes: true,
            minSizeBytes: true,
            maxFiles: true,
            allowedExtensions: true,
            deniedExtensions: true,
            allowedMimeTypes: true,
            allowedCidrs: true,
            allowedCountries: true,
            allowedContinents: true,
            allowedUsers: true,
            startsAt: true,
            linkSchedule: true,
            allowUploaderDelete: true,
            allowOverwrite: true,
            uploaderDeleteWindowSeconds: true,
            expiresAt: true,
            revokedAt: true
        }
    });
}

/** Whether a file request is currently accepting uploads (open, started, unexpired). */
export function fileRequestUsability(request: {
    revokedAt: Date | null;
    expiresAt: Date | null;
    startsAt?: Date | null;
    now?: Date;
}): FileRequestUsability {
    // A drop point has no use cap of its own - maxFiles is counted against the
    // submissions table, not a column here - so it is passed as uncapped.
    return linkUsability(
        {
            revokedAt: request.revokedAt,
            expiresAt: request.expiresAt,
            startsAt: request.startsAt ?? null,
            maxUses: null,
            useCount: 0
        },
        request.now ?? new Date()
    );
}

/** What a drop point's gate answers: the shared link check, or the organization's
 *  external sharing level refusing it. */
export type RequestCheck = LinkCheck | { ok: false; reason: "sharing_blocked" };

/**
 * The one link check a drop point's page and upload route run: open, started,
 * unexpired, inside its weekly hours, from an accepted address and region, and
 * for the account it needs. The PIN is its own gate, and the file cap is counted
 * against the submissions table, so neither is part of this.
 */
export async function fileRequestGate(
    request: NonNullable<FileRequestRecord>,
    ip: string | undefined,
    now: Date = new Date(),
    viewer: LinkViewerSource = sessionLinkViewer
): Promise<RequestCheck> {
    const checked = await checkLink(
        {
            limits: {
                revokedAt: request.revokedAt,
                expiresAt: request.expiresAt,
                startsAt: request.startsAt,
                maxUses: null,
                useCount: 0
            },
            rules: {
                allowedCidrs: request.allowedCidrs,
                allowedCountries: request.allowedCountries,
                allowedContinents: request.allowedContinents
            },
            guards: {
                requireLogin: request.requireLogin,
                allowedUsers: request.allowedUsers,
                linkSchedule: request.linkSchedule
            }
        },
        ip,
        now,
        viewer
    );
    if (!checked.ok) return checked;
    // Read now rather than when the point was made: tightening the owning
    // organization's level stops it on the next visit, loosening brings it back.
    const governor = await connectionGovernor(request.destinationConnectionId);
    if (governor && !sharingLevelAllows(governor.level, linkAudienceOf(request))) {
        return { ok: false, reason: "sharing_blocked" };
    }
    return checked;
}

/** Constant-time PIN/password check. No password set means always open. */
export async function verifyFileRequestPassword(
    passwordHash: string | null,
    presented: string
): Promise<boolean> {
    if (!passwordHash) return true;
    return verifyLinkPassword(presented, passwordHash);
}

/** Cookie name recording a solved PIN for one drop point. */
export function fileRequestUnlockCookie(requestId: string): string {
    return unlockCookieName(DROP_LINK_SCOPE, requestId);
}

/** Sign an unlock marker so the "PIN solved" cookie cannot be forged. Signed
 *  against the current PIN's hash, so changing the PIN ends earlier unlocks. */
export function signFileRequestUnlock(
    requestId: string,
    passwordHash: string | null,
    secret: string
): string {
    return signUnlock(DROP_LINK_SCOPE, requestId, { passwordHash }, secret);
}

/** Constant-time check of an unlock cookie: this drop point, its current PIN,
 *  and not expired. */
export function verifyFileRequestUnlock(
    requestId: string,
    value: string | undefined,
    passwordHash: string | null,
    secret: string
): boolean {
    return verifyUnlock(DROP_LINK_SCOPE, requestId, value, { passwordHash }, secret);
}

/** Parse a stored JSON string array back into a string[] (empty on any error). */
export function parseStringArray(json: string): string[] {
    return parseStringList(json);
}

/** Count how many files have been submitted to a request (for the maxFiles cap). */
export async function countSubmissions(requestId: string): Promise<number> {
    return prisma.fileRequestSubmission.count({ where: { requestId } });
}

/** Record a stored submission against a request; returns its id. */
export async function recordSubmission(entry: {
    requestId: string;
    submittedByUserId?: string | null;
    ipHash?: string | null;
    fileName: string;
    size: bigint;
    storedPath: string;
}): Promise<{ id: string }> {
    return prisma.fileRequestSubmission.create({
        data: {
            requestId: entry.requestId,
            submittedByUserId: entry.submittedByUserId ?? null,
            ipHash: entry.ipHash ?? null,
            fileName: entry.fileName,
            size: entry.size,
            storedPath: entry.storedPath,
            status: "stored"
        },
        select: { id: true }
    });
}

/**
 * Point a submission at where its file ended up. An upload is recorded while it
 * still sits under the name it was received on; only once the scan has cleared
 * it does it move to the name it was destined for, and the row has to follow or
 * the owner's list links to a path that is no longer there.
 */
export async function setSubmissionPath(submissionId: string, storedPath: string): Promise<void> {
    await prisma.fileRequestSubmission.updateMany({
        where: { id: submissionId },
        data: { storedPath }
    });
}

/** One submission's ownership/timing, scoped to its request, or null. */
export async function getSubmission(requestId: string, submissionId: string) {
    return prisma.fileRequestSubmission.findFirst({
        where: { id: submissionId, requestId },
        select: { id: true, submittedByUserId: true, at: true, fileName: true }
    });
}

/**
 * Delete a submission's stored bytes and its record. Scoped to the request so a
 * caller cannot reach another drop point's files. Byte deletion is best-effort
 * (a missing file still clears the record). Returns false if nothing matched.
 */
export async function deleteSubmission(requestId: string, submissionId: string): Promise<boolean> {
    const submission = await prisma.fileRequestSubmission.findFirst({
        where: { id: submissionId, requestId },
        select: {
            id: true,
            storedPath: true,
            request: { select: { destinationConnectionId: true } }
        }
    });
    if (!submission) return false;
    const driver = await getDriverForConnection(submission.request.destinationConnectionId);
    try {
        await driver.delete(normalizeRelPath(submission.storedPath)).catch(() => undefined);
    } finally {
        await driver.dispose();
    }
    await invalidateFolderSizes(
        submission.request.destinationConnectionId,
        normalizeRelPath(submission.storedPath)
    );
    await prisma.fileRequestSubmission.delete({ where: { id: submission.id } });
    return true;
}

/** Delete a submission only if the caller owns its drop point. */
export async function deleteSubmissionForOwner(
    ownerId: string,
    requestId: string,
    submissionId: string
): Promise<boolean> {
    const owns = await prisma.fileRequest.count({ where: { id: requestId, ownerId } });
    if (owns === 0) return false;
    return deleteSubmission(requestId, submissionId);
}

/** The marker an anonymous uploader presents to delete a file they submitted. */
function submissionDeleteMarker(submissionId: string): string {
    return `drop-del:${submissionId}`;
}

/** Sign a per-submission delete token so an anonymous uploader can remove their file. */
export function signSubmissionDelete(submissionId: string, secret: string): string {
    return signMarker(submissionDeleteMarker(submissionId), secret);
}

/** Constant-time check of a submission delete token against the expected value. */
export function verifySubmissionDelete(
    submissionId: string,
    value: string | undefined,
    secret: string
): boolean {
    return verifyMarker(submissionDeleteMarker(submissionId), value, secret);
}

/** Cookie grouping a browser's visits/uploads to one drop point (opaque id). */
export function fileRequestVisitCookie(requestId: string): string {
    return `polaris_dropvisit_${requestId}`;
}

/**
 * Upsert a visitor session: create it on first sight, otherwise bump lastSeenAt
 * (and refresh IP/user when newly known). Powers the owner's Visitors view and
 * the connected-duration figure.
 */
export async function recordVisit(entry: {
    requestId: string;
    visitorKey: string;
    ip?: string | null;
    userId?: string | null;
    userAgent?: string | null;
}): Promise<void> {
    const now = new Date();
    const ipHash = entry.ip
        ? createHash("sha256").update(entry.ip).digest("hex").slice(0, 16)
        : null;
    await prisma.fileRequestVisit.upsert({
        where: {
            requestId_visitorKey: { requestId: entry.requestId, visitorKey: entry.visitorKey }
        },
        create: {
            requestId: entry.requestId,
            visitorKey: entry.visitorKey,
            ip: entry.ip ?? null,
            ipHash,
            userId: entry.userId ?? null,
            userAgent: entry.userAgent ?? null,
            firstSeenAt: now,
            lastSeenAt: now
        },
        update: {
            lastSeenAt: now,
            ...(entry.ip ? { ip: entry.ip, ipHash } : {}),
            ...(entry.userId ? { userId: entry.userId } : {})
        }
    });
}

/** Mark that the given browser session uploaded a file (for the "uploaded?" column). */
export async function bumpVisitUpload(requestId: string, visitorKey: string): Promise<void> {
    await prisma.fileRequestVisit.updateMany({
        where: { requestId, visitorKey },
        data: { uploadCount: { increment: 1 }, lastSeenAt: new Date() }
    });
}

/** Visitor sessions for a drop point (owner-scoped), most-recently-seen first. */
export async function listVisitsForRequest(ownerId: string, requestId: string, limit = 200) {
    const owns = await prisma.fileRequest.count({ where: { id: requestId, ownerId } });
    if (owns === 0) return [];
    return prisma.fileRequestVisit.findMany({
        where: { requestId },
        orderBy: { lastSeenAt: "desc" },
        take: limit,
        select: {
            id: true,
            ip: true,
            userId: true,
            userAgent: true,
            uploadCount: true,
            firstSeenAt: true,
            lastSeenAt: true
        }
    });
}

/** Create a personal drop-point config template; returns its id. */
export async function createTemplate(
    ownerId: string,
    name: string,
    config: string
): Promise<{ id: string }> {
    return prisma.dropPointTemplate.create({
        data: { ownerId, name, config },
        select: { id: true }
    });
}

/** All of a user's saved templates, newest first. */
export async function listTemplates(ownerId: string) {
    return prisma.dropPointTemplate.findMany({
        where: { ownerId },
        orderBy: { createdAt: "desc" },
        select: { id: true, name: true, config: true, createdAt: true }
    });
}

/** One of a user's templates by id, or null. */
export async function getTemplate(ownerId: string, id: string) {
    return prisma.dropPointTemplate.findFirst({
        where: { id, ownerId },
        select: { id: true, name: true, config: true }
    });
}

/** Delete a user's template. Owner-scoped and idempotent. */
export async function deleteTemplate(ownerId: string, id: string): Promise<void> {
    await prisma.dropPointTemplate.deleteMany({ where: { id, ownerId } });
}
