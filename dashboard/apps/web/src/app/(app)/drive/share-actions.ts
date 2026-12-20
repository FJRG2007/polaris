"use server";

/**
 * Share server actions. Creating and revoking a share are metadata mutations, so
 * they live in a Server Action; the byte-serving download path is a public Route
 * Handler. Every action re-resolves the session and re-validates its input with
 * the shared Zod schema before touching the database - the client is never the
 * source of truth for what may be shared or on what terms.
 */

import { logOrigin, visitOrigin } from "@/lib/visitor-privacy";
import { cookies } from "next/headers";
import { getTranslations } from "@/lib/i18n/request";
import { revalidatePath } from "next/cache";
import { loadEnv } from "@polaris/config";
import { sharingBaseUrl } from "@/lib/domain-service";
import { ensureShareReachability } from "@/lib/public-reach";
import { z } from "zod";
import { toShareRow } from "./shared-links/share-row";
import type { ShareRow } from "./shared-links/shared-links-view";
import {
    normalizeRelPath,
    createShareSchema,
    updateShareSchema,
    type DriveAction,
    type UpdateShareInput
} from "@polaris/core";
import { requirePermission } from "@/lib/session";
import { toLinkVisitor, type LinkVisitor } from "@/lib/link-visitor";
import {
    createShare,
    findOwnedShareTarget,
    listSharesForOwner,
    listShareAccessLogs,
    resolveShareByToken,
    revealShareLink,
    revokeShare,
    shareUnlockCookie,
    shareUsability,
    signShareUnlock,
    updateShare,
    verifySharePassword
} from "@/lib/share-service";
import { recordAudit } from "@/lib/audit-service";
import {
    authorizeDrive,
    authorizeDriveChange,
    DriveAccessError,
    DriveLockedError
} from "@/lib/drive-authz";
import { rateLimit, resetRateLimit } from "@/lib/rate-limit-service";
import { sharingRefusal } from "@/lib/external-sharing-message";
import { clientIp, hashForLog } from "@/lib/request-context";

/** Attempts allowed before a public password gate blocks, and the window. */
const UNLOCK_LIMIT = 10;
const UNLOCK_WINDOW_MS = 15 * 60 * 1000;

/** The powers a link hands its holder, and the Drive verb each one exercises. */
type SharePowers = Pick<
    UpdateShareInput,
    "allowUpload" | "allowRename" | "allowDelete" | "allowCreateFolder" | "allowOverwrite"
>;

const SHARE_POWER_ACTION: Record<keyof SharePowers, DriveAction> = {
    allowUpload: "write",
    allowCreateFolder: "write",
    allowOverwrite: "write",
    allowRename: "rename",
    allowDelete: "delete"
};

/**
 * Assert the caller may do, on this path, everything the link lets its holder
 * do. A share acts through the connection with no second look at who made it,
 * so a power the maker does not hold is one they could hand to anybody.
 */
async function authorizeSharePowers(
    userId: string,
    connectionId: string,
    path: string,
    powers: SharePowers
): Promise<void> {
    const keys = Object.keys(SHARE_POWER_ACTION) as (keyof SharePowers)[];
    const actions = new Set(
        keys.filter((key) => powers[key]).map((key) => SHARE_POWER_ACTION[key])
    );
    for (const action of actions) await authorizeDrive(userId, connectionId, path, action);
    if (powers.allowOverwrite) {
        await authorizeDriveChange(userId, connectionId, path, { anyone: true });
    }
}

/** The error a refused Drive check reads as, or null when it was something else. */
async function driveRefusal(caught: unknown): Promise<string | null> {
    const t = await getTranslations("drive");
    if (caught instanceof DriveLockedError) return t("errors.locationLocked");
    if (caught instanceof DriveAccessError) return t("errors.locationDenied");
    return null;
}

/** One access-log row as shown to the share owner. */
export interface ShareLogRow {
    id: string;
    at: string;
    ip: string | null;
    /** The anonymous visitor's country, from the address. */
    country: string | null;
    action: string;
    reason: string | null;
    /** The visitor's Polaris account when they were signed in, else null. */
    visitor: LinkVisitor | null;
}

/** Create a share and return the absolute link to hand out (once). */
export async function createShareAction(input: unknown): Promise<{ url?: string; error?: string }> {
    const user = await requirePermission("shares.create");
    const parsed = createShareSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("drive"))("errors.invalidShare")
        };
    // A share link serves the path through the connection itself, with no
    // second look at who made it - so the person making it has to be able to
    // download it now, through the same check the Drive screens make. Holding
    // shares.create is permission to share what you can read, not anything a
    // connection id can name.
    try {
        await authorizeDrive(user.id, parsed.data.connectionId, parsed.data.path, "download");
        await authorizeSharePowers(
            user.id,
            parsed.data.connectionId,
            parsed.data.path,
            parsed.data
        );
    } catch (caught) {
        const error = await driveRefusal(caught);
        if (error) return { error };
        throw caught;
    }
    let created: { id: string; token: string };
    try {
        created = await createShare(user.id, parsed.data);
    } catch (caught) {
        const refusal = await sharingRefusal(caught);
        if (refusal) return { error: refusal };
        throw caught;
    }
    const { id, token } = created;
    await recordAudit({
        actorId: user.id,
        action: "share.create",
        targetType: "share",
        targetId: id,
        metadata: {
            connectionId: parsed.data.connectionId,
            path: parsed.data.path,
            kind: parsed.data.kind,
            hasPassword: Boolean(parsed.data.password),
            allowUpload: parsed.data.allowUpload
        }
    });
    // Behind NAT with no public domain, raise a Cloudflare tunnel so the link works.
    await ensureShareReachability();
    revalidatePath("/drive/shared-links");
    return { url: `${await sharingBaseUrl()}/s/${token}` };
}

/** Reveal a share's link again (owner-only; decrypts the stored token). */
export async function revealShareLinkAction(
    shareId: string
): Promise<{ url?: string; error?: string }> {
    const user = await requirePermission("shares.create");
    const url = await revealShareLink(user.id, shareId);
    if (!url) {
        return {
            error: (await getTranslations("drive"))("errors.cannotReveal")
        };
    }
    return { url };
}

/**
 * Edit an existing share's guardrails (owner-scoped): the same limits the create
 * dialog offers, validated by the shared schema. Only the fields sent change.
 */
export async function updateShareAction(
    shareId: string,
    input: unknown
): Promise<{ error?: string }> {
    const user = await requirePermission("shares.create");
    const parsed = updateShareSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("drive"))("errors.invalidShare")
        };
    const edit = parsed.data;
    const target = await findOwnedShareTarget(user.id, shareId);
    if (!target) return { error: (await getTranslations("drive"))("errors.invalidShare") };
    try {
        await authorizeSharePowers(user.id, target.connectionId, target.path, edit);
    } catch (caught) {
        const error = await driveRefusal(caught);
        if (error) return { error };
        throw caught;
    }
    try {
        await updateShare(user.id, shareId, {
            password: edit.password ? edit.password : edit.clearPassword ? null : undefined,
            maxDownloads: edit.maxDownloads,
            expiresAt: edit.expiresAt,
            allowDownload: edit.allowDownload,
            allowPreview: edit.allowPreview,
            allowUpload: edit.allowUpload,
            allowRename: edit.allowRename,
            allowDelete: edit.allowDelete,
            allowCreateFolder: edit.allowCreateFolder,
            allowOverwrite: edit.allowOverwrite,
            allowedCidrs: edit.allowedCidrs,
            allowedCountries: edit.allowedCountries,
            allowedContinents: edit.allowedContinents,
            startsAt: edit.startsAt,
            schedule: edit.schedule,
            requireLogin: edit.requireLogin,
            allowedUsers: edit.allowedUsers
        });
    } catch (caught) {
        const refusal = await sharingRefusal(caught);
        if (refusal) return { error: refusal };
        throw caught;
    }
    await recordAudit({
        actorId: user.id,
        action: "share.update",
        targetType: "share",
        targetId: shareId
    });
    revalidatePath("/drive/shared-links");
    return {};
}

/** Fetch the access log for a share the caller owns. */
export async function getShareLogsAction(shareId: string): Promise<{ logs: ShareLogRow[] }> {
    const user = await requirePermission("shares.create");
    const logs = await listShareAccessLogs(user.id, shareId);
    return {
        logs: logs.map((row) => ({
            id: row.id,
            at: row.at.toISOString(),
            ...logOrigin(visitOrigin({ userId: row.user?.id, ip: row.ip })),
            action: row.action,
            reason: row.reason,
            visitor: toLinkVisitor(row.user)
        }))
    };
}

const itemLinksSchema = z.object({
    connectionId: z.string().trim().min(1).max(200),
    path: z.string().max(4096)
});

/**
 * The links that already exist for one item, for the dialog that shares it.
 * The caller's own, the same set the shared-links page lists: a link somebody
 * else made is theirs to see and manage, not the reader's. Revoked ones are
 * left out - they no longer open anything.
 */
export async function itemLinksAction(input: unknown): Promise<{ links: ShareRow[] }> {
    const user = await requirePermission("drive.read");
    const parsed = itemLinksSchema.safeParse(input);
    if (!parsed.success) return { links: [] };
    let path: string;
    try {
        path = normalizeRelPath(parsed.data.path);
    } catch {
        return { links: [] };
    }
    const shares = await listSharesForOwner(user.id, {
        connectionId: parsed.data.connectionId,
        path
    });
    return { links: shares.filter((share) => !share.revokedAt).map(toShareRow) };
}

/** Revoke a share the caller owns. Owner-scoped, so it cannot touch others'. */
export async function revokeShareAction(shareId: string): Promise<void> {
    const user = await requirePermission("shares.create");
    await revokeShare(user.id, shareId);
    await recordAudit({
        actorId: user.id,
        action: "share.revoke",
        targetType: "share",
        targetId: shareId
    });
    revalidatePath("/drive/shared-links");
}

/**
 * Public action: verify a share's link password and, on success, set an
 * unforgeable httpOnly cookie so subsequent page loads and downloads for this
 * share skip the prompt. No session required - the link plus the password is the
 * credential. Returns a generic failure so it cannot be used as an oracle.
 */
export async function unlockShareAction(
    token: string,
    password: string
): Promise<{ error?: string }> {
    const share = await resolveShareByToken(token);
    if (!share) return { error: (await getTranslations("drive"))("errors.linkUnavailable") };
    if (!shareUsability(share).ok)
        return { error: (await getTranslations("drive"))("errors.linkGone") };

    const limitKey = `share-unlock:${share.id}:${hashForLog(await clientIp()) ?? "unknown"}`;
    if (!(await rateLimit(limitKey, UNLOCK_LIMIT, UNLOCK_WINDOW_MS)).ok) {
        return { error: (await getTranslations("drive"))("errors.tooManyAttempts") };
    }

    if (!(await verifySharePassword(share.passwordHash, password))) {
        return { error: (await getTranslations("drive"))("errors.wrongPassword") };
    }
    await resetRateLimit(limitKey);
    const env = loadEnv();
    const store = await cookies();
    const unlock = signShareUnlock(share.id, share.passwordHash, env.POLARIS_AUTH_SECRET);
    store.set(shareUnlockCookie(share.id), unlock, {
        httpOnly: true,
        sameSite: "lax",
        secure: env.POLARIS_SECURE_COOKIES,
        path: "/",
        maxAge: 60 * 60 * 12
    });
    return {};
}
