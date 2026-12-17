/**
 * Share service. A share exposes one file or folder from a connection to people
 * outside the app - anyone with the link, optionally gated by a password, an
 * expiry, and a download cap. The raw token lives only in the URL we return once
 * at creation; the database stores its hash, so a dump yields no working links.
 * Every limit is enforced here, server-side, on each access - the public pages
 * never trust the client to honor its own constraints.
 */

import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { normalizeRelPath, parentPath } from "@polaris/core";
import type { CreateShareInput, LinkSchedule } from "@polaris/core";
import { sharingBaseUrl } from "@/lib/domain-service";
import { generateToken, hashToken } from "@polaris/core/tokens";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import { hashLinkPassword, verifyLinkPassword } from "@polaris/core/link-password";
import {
    checkLink,
    linkGeoAllowed,
    linkIpAllowed,
    linkUsability,
    peopleRuleChanges,
    storedPeopleRules,
    LINK_GUARD_FIELDS,
    type LinkCheck,
    signUnlock,
    unlockCookieName,
    verifyUnlock,
    type LinkUsability
} from "@/lib/link-guards";
import { linkVisitorId, linkVisitorSelect } from "@/lib/link-visitor";
import {
    assertLinkAllowed,
    linkStillAllowed,
    SharingBlockedError,
    linkAudienceOf,
    connectionGovernor
} from "@/lib/external-sharing";
import { sharingLevelAllows } from "@polaris/core";

/** The unlock-cookie namespace shares are signed under. */
const SHARE_LINK_SCOPE = "share";

/** A share as needed by the public access path. */
export type ShareRecord = Awaited<ReturnType<typeof resolveShareByToken>>;

/** What a share's gate answers: the shared link check, or the organization's
 *  external sharing level refusing it. */
export type ShareCheck = LinkCheck | { ok: false; reason: "sharing_blocked" };

/** Why a share cannot currently be used, or `ok`. */
export type ShareUsability = LinkUsability;

/** Create a share and return the one-time raw token to embed in the link. */
export async function createShare(
    ownerId: string,
    input: CreateShareInput
): Promise<{ id: string; token: string }> {
    // The owning organization's external sharing level, asked in the service so
    // the Drive screen, the API and the MCP tool all meet it.
    await assertLinkAllowed(input.connectionId, {
        requireLogin: input.requireLogin,
        allowedUsers: JSON.stringify(input.allowedUsers),
        kind: input.kind
    });
    const token = generateToken();
    const path = normalizeRelPath(input.path);
    const passwordHash = input.password ? await hashLinkPassword(input.password) : null;
    const tokenBlob = encryptSecret(token, loadEnv().POLARIS_MASTER_KEY);
    const share = await prisma.share.create({
        data: {
            connectionId: input.connectionId,
            path,
            ownerId,
            kind: input.kind,
            tokenHash: hashToken(token),
            encryptedToken: tokenBlob.ciphertext,
            tokenNonce: tokenBlob.nonce,
            tokenKeyId: tokenBlob.keyId,
            passwordHash,
            maxDownloads: input.maxDownloads ?? null,
            expiresAt: input.expiresAt ?? null,
            allowUpload: input.allowUpload,
            allowRename: input.allowRename,
            allowDelete: input.allowDelete,
            allowCreateFolder: input.allowCreateFolder,
            allowOverwrite: input.allowOverwrite,
            allowDownload: input.allowDownload,
            allowPreview: input.allowPreview,
            allowedCidrs: JSON.stringify(input.allowedCidrs),
            allowedCountries: JSON.stringify(input.allowedCountries),
            allowedContinents: JSON.stringify(input.allowedContinents),
            startsAt: input.startsAt,
            ...storedPeopleRules(input),
            invites:
                input.kind === "invite"
                    ? { create: input.inviteUserIds.map((userId) => ({ userId })) }
                    : undefined
        },
        select: { id: true }
    });
    return { id: share.id, token };
}

/** Every share owned by a user, with its connection name, newest first. */
export async function listSharesForOwner(
    ownerId: string,
    /** Only the links of this one item, for the dialog that shares it. */
    item?: { connectionId: string; path: string }
) {
    return prisma.share.findMany({
        where: item ? { ownerId, connectionId: item.connectionId, path: item.path } : { ownerId },
        orderBy: { createdAt: "desc" },
        select: {
            id: true,
            path: true,
            kind: true,
            connectionId: true,
            allowUpload: true,
            allowRename: true,
            allowDelete: true,
            allowCreateFolder: true,
            allowDownload: true,
            allowPreview: true,
            allowOverwrite: true,
            allowedCidrs: true,
            allowedCountries: true,
            allowedContinents: true,
            passwordHash: true,
            maxDownloads: true,
            downloadCount: true,
            expiresAt: true,
            revokedAt: true,
            createdAt: true,
            encryptedToken: true,
            ...LINK_GUARD_FIELDS,
            connection: { select: { name: true } }
        }
    });
}

/** Decrypt and return the raw link for a share the caller owns, or null. */
export async function revealShareLink(ownerId: string, shareId: string): Promise<string | null> {
    const share = await prisma.share.findFirst({
        where: { id: shareId, ownerId },
        select: { encryptedToken: true, tokenNonce: true, tokenKeyId: true }
    });
    if (!share?.encryptedToken || !share.tokenNonce) return null;
    const token = decryptSecret(
        {
            ciphertext: Buffer.from(share.encryptedToken),
            nonce: Buffer.from(share.tokenNonce),
            keyId: share.tokenKeyId ?? ""
        },
        loadEnv().POLARIS_MASTER_KEY
    );
    return `${await sharingBaseUrl()}/s/${token}`;
}

/** Update a share's guardrails. Owner-scoped; only the given fields change. */
export async function updateShare(
    ownerId: string,
    shareId: string,
    input: {
        password?: string | null;
        maxDownloads?: number | null;
        expiresAt?: Date | null;
        allowDownload?: boolean;
        allowPreview?: boolean;
        allowUpload?: boolean;
        allowRename?: boolean;
        allowDelete?: boolean;
        allowCreateFolder?: boolean;
        allowOverwrite?: boolean;
        allowedCidrs?: string[];
        allowedCountries?: string[];
        allowedContinents?: string[];
        startsAt?: Date | null;
        schedule?: LinkSchedule | null;
        requireLogin?: boolean;
        allowedUsers?: string[];
    }
): Promise<void> {
    // An edit is a share like any other: what it would leave behind has to be
    // something the owning organization's level lets through. Revoking is always
    // allowed, and so is an edit that brings a blocked link into line.
    const current = await prisma.share.findFirst({
        where: { id: shareId, ownerId },
        select: { connectionId: true, kind: true, requireLogin: true, allowedUsers: true }
    });
    if (current) {
        const governor = await connectionGovernor(current.connectionId);
        const audience = linkAudienceOf({
            kind: current.kind,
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
    if (input.password !== undefined) {
        data.passwordHash = input.password ? await hashLinkPassword(input.password) : null;
    }
    if (input.maxDownloads !== undefined) data.maxDownloads = input.maxDownloads;
    if (input.expiresAt !== undefined) data.expiresAt = input.expiresAt;
    if (input.allowDownload !== undefined) data.allowDownload = input.allowDownload;
    if (input.allowPreview !== undefined) data.allowPreview = input.allowPreview;
    if (input.allowUpload !== undefined) data.allowUpload = input.allowUpload;
    if (input.allowRename !== undefined) data.allowRename = input.allowRename;
    if (input.allowDelete !== undefined) data.allowDelete = input.allowDelete;
    if (input.allowCreateFolder !== undefined) data.allowCreateFolder = input.allowCreateFolder;
    if (input.allowOverwrite !== undefined) data.allowOverwrite = input.allowOverwrite;
    if (input.allowedCidrs !== undefined) data.allowedCidrs = JSON.stringify(input.allowedCidrs);
    if (input.allowedCountries !== undefined) {
        data.allowedCountries = JSON.stringify(input.allowedCountries);
    }
    if (input.allowedContinents !== undefined) {
        data.allowedContinents = JSON.stringify(input.allowedContinents);
    }
    Object.assign(data, peopleRuleChanges(input));
    await prisma.share.updateMany({ where: { id: shareId, ownerId }, data });
}

/** Where a share the caller owns points, or null when it is not theirs. */
export async function findOwnedShareTarget(ownerId: string, shareId: string) {
    return prisma.share.findFirst({
        where: { id: shareId, ownerId },
        select: { connectionId: true, path: true }
    });
}

/** Access-log entries for a share the caller owns, newest first (owner-visible). */
export async function listShareAccessLogs(ownerId: string, shareId: string) {
    const owns = await prisma.share.count({ where: { id: shareId, ownerId } });
    if (owns === 0) return [];
    return prisma.shareAccessLog.findMany({
        where: { shareId },
        orderBy: { at: "desc" },
        take: 500,
        select: {
            id: true,
            at: true,
            ip: true,
            action: true,
            reason: true,
            user: { select: linkVisitorSelect }
        }
    });
}

/** Revoke a share owned by the user. Idempotent; scoped so IDOR is impossible. */
export async function revokeShare(ownerId: string, shareId: string): Promise<void> {
    await prisma.share.updateMany({
        where: { id: shareId, ownerId, revokedAt: null },
        data: { revokedAt: new Date() }
    });
}

/** Resolve a share by its raw token (looked up by hash), or null. */
export async function resolveShareByToken(token: string) {
    return prisma.share.findUnique({
        where: { tokenHash: hashToken(token) },
        select: {
            id: true,
            connectionId: true,
            // Whose Drive limits an upload through the link is held to.
            ownerId: true,
            path: true,
            kind: true,
            passwordHash: true,
            maxDownloads: true,
            downloadCount: true,
            expiresAt: true,
            allowUpload: true,
            allowRename: true,
            allowDelete: true,
            allowCreateFolder: true,
            allowDownload: true,
            allowPreview: true,
            allowOverwrite: true,
            allowedCidrs: true,
            allowedCountries: true,
            allowedContinents: true,
            revokedAt: true,
            ...LINK_GUARD_FIELDS,
            connection: { select: { name: true, orgId: true } }
        }
    });
}

/**
 * Every rule a share's link carries, judged by the check every public link runs:
 * live (start, expiry, download cap), inside its hours, from an accepted address,
 * and opened by an account it accepts. The page and every token route ask this.
 */
export async function checkShare(
    share: NonNullable<ShareRecord>,
    ip: string | undefined,
    now: Date = new Date()
): Promise<ShareCheck> {
    const checked = await checkLink(
        {
            limits: {
                revokedAt: share.revokedAt,
                startsAt: share.startsAt,
                expiresAt: share.expiresAt,
                maxUses: share.maxDownloads,
                useCount: share.downloadCount
            },
            rules: share,
            guards: share
        },
        ip,
        now
    );
    if (!checked.ok) return checked;
    // The owning organization's level, read now rather than when the link was
    // made: tightening it stops this link on the next open, and loosening it
    // brings the same link back.
    if (!(await linkStillAllowed(share.connection.orgId, share))) {
        return { ok: false, reason: "sharing_blocked" };
    }
    return checked;
}

/**
 * Whether a client IP is permitted by a share's IP/CIDR allowlist. An empty or
 * unparseable rule list means no restriction (anyone with the link). Enforced on
 * every public access before any bytes or listing are served.
 */
export function shareIpAllowed(allowedCidrsJson: string, ip: string | undefined): boolean {
    return linkIpAllowed(allowedCidrsJson, ip);
}

/** Whether a client IP passes a share's country/continent allowlist (async: may resolve geo). */
export async function shareGeoAllowed(
    allowedCountriesJson: string,
    allowedContinentsJson: string,
    ip: string | undefined
): Promise<boolean> {
    return linkGeoAllowed(allowedCountriesJson, allowedContinentsJson, ip);
}

/** Whether a share is currently serveable (not revoked, expired, or exhausted). */
export function shareUsability(share: {
    revokedAt: Date | null;
    startsAt?: Date | null;
    expiresAt: Date | null;
    maxDownloads: number | null;
    downloadCount: number;
    now?: Date;
}): ShareUsability {
    return linkUsability(
        {
            revokedAt: share.revokedAt,
            startsAt: share.startsAt,
            expiresAt: share.expiresAt,
            maxUses: share.maxDownloads,
            useCount: share.downloadCount
        },
        share.now ?? new Date()
    );
}

/** Constant-time password check for a share. No password set means always open. */
export async function verifySharePassword(
    passwordHash: string | null,
    presented: string
): Promise<boolean> {
    if (!passwordHash) return true;
    return verifyLinkPassword(presented, passwordHash);
}

/**
 * Atomically account for one download, enforcing the cap in the same statement so
 * concurrent requests can never exceed maxDownloads. Returns true if this request
 * is allowed to proceed. Shares with no cap just increment the counter.
 */
export async function registerDownload(shareId: string): Promise<boolean> {
    const result = await prisma.share.updateMany({
        where: {
            id: shareId,
            revokedAt: null,
            OR: [
                { maxDownloads: null },
                { maxDownloads: { gt: prisma.share.fields.downloadCount } }
            ]
        },
        data: { downloadCount: { increment: 1 } }
    });
    return result.count === 1;
}

/**
 * Append an access-log entry for a share. Never throws; logging must not block.
 * The visitor's account, when they are signed in, is read from this request's
 * own session here rather than passed in, so every route that logs records it
 * and none of them can be handed one.
 */
export async function logShareAccess(entry: {
    shareId: string;
    action: string;
    reason?: string;
    ip?: string;
    ipHash?: string;
    userAgentHash?: string;
}): Promise<void> {
    try {
        await prisma.shareAccessLog.create({
            data: {
                shareId: entry.shareId,
                action: entry.action,
                reason: entry.reason,
                ip: entry.ip,
                ipHash: entry.ipHash,
                userAgentHash: entry.userAgentHash,
                userId: await linkVisitorId()
            }
        });
    } catch {
        // Swallow: an access-log failure must not break the download path.
    }
}

/** Cookie name that records a solved password for one share. */
export function shareUnlockCookie(shareId: string): string {
    return unlockCookieName(SHARE_LINK_SCOPE, shareId);
}

/**
 * Sign an unlock marker for a share with the app secret so the "password solved"
 * cookie cannot be forged: only the server, holding POLARIS_AUTH_SECRET, can mint
 * a value the download path will accept. Signed against the share's current
 * password hash, so changing the password ends every unlock handed out before.
 */
export function signShareUnlock(
    shareId: string,
    passwordHash: string | null,
    secret: string
): string {
    return signUnlock(SHARE_LINK_SCOPE, shareId, { passwordHash }, secret);
}

/** Constant-time check of an unlock cookie: this share, its current password,
 *  and not expired. */
export function verifyShareUnlock(
    shareId: string,
    value: string | undefined,
    passwordHash: string | null,
    secret: string
): boolean {
    return verifyUnlock(SHARE_LINK_SCOPE, shareId, value, { passwordHash }, secret);
}

/**
 * Resolve a requested path against a share's root. A file share serves exactly
 * its path; a folder share serves any descendant. Returns the normalized absolute
 * (connection-relative) path, or null if the request escapes the shared subtree.
 */
export function resolveWithinShare(sharePath: string, requested: string | null): string | null {
    const root = normalizeRelPath(sharePath);
    if (!requested) return root;
    const target = normalizeRelPath(requested);
    if (target === root) return target;
    if (root === "" || target.startsWith(`${root}/`)) return target;
    return null;
}

/** What a share address resolved to once it was checked against the source. */
export type ShareLanding = {
    /** The path that exists: the requested one, or its nearest ancestor inside the share. */
    path: string;
    kind: "file" | "dir" | "symlink";
    size: bigint;
    /**
     * The requested path when it no longer exists and an ancestor was shown in
     * its place (renamed, moved or deleted since the link was copied). Always
     * inside the share, so naming it reveals nothing the visitor could not see.
     */
    missing: string | null;
};

/**
 * Land a share address on something that exists. A `?p` that points at a
 * folder or file renamed, moved or deleted after the link was copied must not
 * take the whole share down with it: walk up to the nearest ancestor that still
 * stats, stopping at the share's own root. Returns null only when the shared
 * item itself cannot be read - the one case that really is "link unavailable".
 * A request outside the subtree lands on the root, as it always has.
 */
export async function landWithinShare(
    sharePath: string,
    requested: string | null,
    stat: (path: string) => Promise<{ kind: ShareLanding["kind"]; size: bigint }>
): Promise<ShareLanding | null> {
    const root = normalizeRelPath(sharePath);
    const target = resolveWithinShare(sharePath, requested) ?? root;
    let candidate = target;
    for (;;) {
        try {
            const found = await stat(candidate);
            // An ancestor stands in for what went missing; it is a folder by
            // construction, but a file that took a folder's place is not one.
            if (candidate !== target && found.kind !== "dir" && candidate !== root) {
                throw new Error("not a folder");
            }
            return {
                path: candidate,
                kind: found.kind,
                size: found.size,
                missing: candidate === target ? null : target
            };
        } catch {
            if (candidate === root) return null;
            const parent = parentPath(candidate);
            // parentPath of a top-level entry is the source root (""): only a
            // share rooted there may climb to it.
            candidate = parent.length >= root.length ? parent : root;
        }
    }
}
