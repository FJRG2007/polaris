/**
 * New devices of an account reaching its end-to-end keys from its other
 * devices (docs/chat-e2ee-mls.md, "New devices of an account"): the server
 * half. It stores and relays bytes it cannot open - the new device's
 * ephemeral public key one way, the account key sealed to it the other - and
 * keeps the account's device-trust mode, which only a device holding the
 * account key can sign.
 *
 * Every consumer of the account key goes through this one path to a new
 * device: sealed chat (its history keys are sealed to the account key), sealed
 * Drive (the Drive key is sealed under it) and sealed calls (their keys follow
 * the chat groups). The vault is not one: its key comes from the master
 * password on every device and never travels between devices.
 */

import { prisma } from "@polaris/db";
import type { QrKeyTransfer } from "@polaris/core";
import { publishChatChange } from "@/lib/chat/live";
import { describeOrigin } from "@/lib/session-directory";
import { requestRotation } from "./account-key-rotation";
import { announceDeviceRemoval } from "./mls-delivery";
import * as handover from "@polaris/chat-crypto/device-handover";
import { offerCommitment } from "@polaris/chat-crypto/qr-approval";

/** How long a request waits for an answer: a phone signed in on a trip may meet the laptop a week later. */
export const REQUEST_TTL_MS = 14 * 24 * 60 * 60_000;
/** At most this many open requests per account; a new one past it replaces the oldest. */
export const MAX_OPEN_REQUESTS = 20;

export class HandoverRefusal extends Error {
    constructor(
        readonly reason: "unknown" | "answered" | "code" | "stale" | "signature" | "no-key"
    ) {
        super(reason);
        this.name = "HandoverRefusal";
    }
}

/** The account's mode as stored: what the server serves, which devices check. */
export interface StoredTrust {
    readonly mode: handover.DeviceTrustMode;
    readonly revision: number;
    readonly akVersion: number;
    readonly signature: Uint8Array;
}

export async function deviceTrust(userId: string): Promise<StoredTrust | null> {
    const row = await prisma.e2eeDeviceTrust.findUnique({
        where: { userId },
        select: { mode: true, revision: true, akVersion: true, signature: true }
    });
    if (!row || !handover.DEVICE_TRUST_MODES.includes(row.mode as handover.DeviceTrustMode))
        return null;
    return {
        mode: row.mode as handover.DeviceTrustMode,
        revision: row.revision,
        akVersion: row.akVersion,
        signature: new Uint8Array(row.signature)
    };
}

/** The mode the server itself acts on: what is stored, else the default. */
export async function serverMode(userId: string): Promise<handover.DeviceTrustMode> {
    return (await deviceTrust(userId))?.mode ?? "convenient";
}

/**
 * Store a new revision of the mode, signed by the account's current key. Only
 * a newer revision is taken, so a replayed statement changes nothing.
 */
export async function setDeviceTrust(userId: string, input: StoredTrust): Promise<void> {
    const key = await prisma.chatAccountKey.findUnique({
        where: { userId },
        select: { akVersion: true, signPublicKey: true }
    });
    if (!key) throw new HandoverRefusal("no-key");
    if (key.akVersion !== input.akVersion) throw new HandoverRefusal("stale");
    const statement = {
        userId,
        mode: input.mode,
        revision: input.revision,
        akVersion: input.akVersion
    };
    if (
        !(await handover.verifyTrustStatement(
            new Uint8Array(key.signPublicKey),
            statement,
            input.signature
        ))
    )
        throw new HandoverRefusal("signature");
    const data = {
        mode: input.mode,
        revision: input.revision,
        akVersion: input.akVersion,
        signature: Buffer.from(input.signature)
    };
    const current = await prisma.e2eeDeviceTrust.findUnique({
        where: { userId },
        select: { revision: true }
    });
    if (!current) {
        await prisma.e2eeDeviceTrust.create({ data: { userId, ...data } }).catch(() => {
            throw new HandoverRefusal("stale");
        });
        return;
    }
    const moved = await prisma.e2eeDeviceTrust.updateMany({
        where: { userId, revision: { lt: input.revision } },
        data
    });
    if (moved.count === 0) throw new HandoverRefusal("stale");
}

/** One request as the account's devices see it. */
export interface RequestView {
    readonly requestId: string;
    readonly newDeviceId: string;
    readonly publicKey: Uint8Array;
    readonly origin: string;
    readonly createdAt: Date;
}

/** Tell the account's open screens that a request moved; a frame with no content. */
function announce(userId: string): void {
    publishChatChange({ kind: "device-key", actorId: userId, audience: [userId] });
}

/** Browser and system, address and country of a session, as the sessions list says them. */
async function originOf(sessionId: string): Promise<string> {
    const state = await prisma.sessionState.findUnique({
        where: { sessionId },
        select: {
            ip: true,
            country: true,
            userAgent: true,
            userAgentBrands: true,
            userAgentPlatform: true
        }
    });
    if (state)
        return describeOrigin(
            state.ip,
            state.country,
            state.userAgent,
            state.userAgentBrands,
            state.userAgentPlatform
        );
    const session = await prisma.session.findUnique({
        where: { id: sessionId },
        select: { ipAddress: true, userAgent: true }
    });
    return describeOrigin(session?.ipAddress, null, session?.userAgent);
}

/**
 * A device of the account without its key asks for it. The same device asking
 * again with the same key keeps its request (and any answer waiting on it); a
 * new key replaces it. Answers the request, the mode the server holds, and how
 * many other sessions the account has signed in - none means nobody can answer,
 * and the device offers the password, passkey or recovery code instead.
 */
export async function openRequest(
    userId: string,
    sessionId: string,
    newDeviceId: string,
    publicKey: Uint8Array,
    now = new Date()
): Promise<{ requestId: string; created: boolean; otherSessions: number }> {
    const expiresAt = new Date(now.getTime() + REQUEST_TTL_MS);
    const existing = await prisma.e2eeDeviceKeyRequest.findUnique({
        where: { userId_newDeviceId: { userId, newDeviceId } },
        select: { id: true, publicKey: true, sessionId: true }
    });
    let requestId: string;
    let created = false;
    if (
        existing &&
        Buffer.from(existing.publicKey).equals(Buffer.from(publicKey)) &&
        existing.sessionId === sessionId
    ) {
        requestId = existing.id;
        await prisma.e2eeDeviceKeyRequest.update({
            where: { id: existing.id },
            data: { expiresAt }
        });
    } else {
        await prisma.e2eeDeviceKeyRequest.deleteMany({
            where: { userId, OR: [{ newDeviceId }, { expiresAt: { lt: now } }] }
        });
        const open = await prisma.e2eeDeviceKeyRequest.findMany({
            where: { userId },
            orderBy: { createdAt: "desc" },
            skip: MAX_OPEN_REQUESTS - 1,
            select: { id: true }
        });
        if (open.length)
            await prisma.e2eeDeviceKeyRequest.deleteMany({
                where: { id: { in: open.map((row) => row.id) } }
            });
        // The same session asking again - its storage cleared, a rotation it catches up on - is
        // the device the account was already told of: no second alert, no second notice (BUG-0313).
        const announcedAt = await sessionAnnounced(userId, sessionId);
        const row = await prisma.e2eeDeviceKeyRequest.create({
            data: {
                userId,
                sessionId,
                newDeviceId,
                publicKey: Buffer.from(publicKey),
                origin: await originOf(sessionId),
                expiresAt,
                announcedAt
            },
            select: { id: true, origin: true }
        });
        requestId = row.id;
        created = true;
        // Convenient: the session's sign-in alert already told the account of this
        // device, and that is the one notice it gets - no rewrite that puts it back
        // to unread, no second notice (BUG-0318). Strict says so every time, since
        // nothing reaches the device until somebody approves it.
        if ((await serverMode(userId)) === "strict")
            await notifyNewDevice(userId, row.origin, now, true, sessionId);
        else if (!announcedAt) await markAnnounced(userId, sessionId, now);
    }
    announce(userId);
    const otherSessions = await prisma.session.count({
        where: { userId, id: { not: sessionId }, expiresAt: { gt: now } }
    });
    return { requestId, created, otherSessions };
}

/**
 * "New device added" on every other device of the account, with where and
 * when, linking to where it is removed: the session's sign-in alert, rewritten
 * to say so. Answers whether the bell holds it.
 */
async function notifyNewDevice(
    userId: string,
    origin: string,
    at: Date,
    strict: boolean,
    sessionId: string,
    resurface = true
): Promise<boolean> {
    try {
        const events = await import("@/lib/notifications/security-events");
        return await events.notifyKeyDeviceAdded(userId, origin, at, strict, sessionId, resurface);
    } catch (caught) {
        // Telling the account is never worth failing the device it is about.
        console.error("polaris: could not raise the new key device alert:", caught);
        return false;
    }
}

/**
 * When the account was told of this session's key device, or null: kept on the
 * session, and read from its earlier requests for a session with no state row.
 */
export async function sessionAnnounced(userId: string, sessionId: string): Promise<Date | null> {
    const state = await prisma.sessionState.findUnique({
        where: { sessionId },
        select: { userId: true, keyDeviceAnnouncedAt: true }
    });
    if (state?.userId === userId && state.keyDeviceAnnouncedAt) return state.keyDeviceAnnouncedAt;
    const earlier = await prisma.e2eeDeviceKeyRequest.findFirst({
        where: { userId, sessionId, announcedAt: { not: null } },
        select: { announcedAt: true }
    });
    return earlier?.announcedAt ?? null;
}

/** The account was told of this session's key device: no notice for any request of it, this one or later. */
async function markAnnounced(userId: string, sessionId: string, at: Date): Promise<void> {
    await prisma.e2eeDeviceKeyRequest.updateMany({
        where: { userId, sessionId, announcedAt: null },
        data: { announcedAt: at }
    });
    await prisma.sessionState.updateMany({
        where: { sessionId, userId, keyDeviceAnnouncedAt: null },
        data: { keyDeviceAnnouncedAt: at }
    });
}

/** What the new device reads back: the sealed key, a refusal, or nothing yet. */
export async function delivery(
    userId: string,
    sessionId: string,
    requestId: string
): Promise<
    | { state: "answered"; transfer: QrKeyTransfer }
    | { state: "denied" }
    | { state: "waiting" }
    | { state: "unknown" }
> {
    const row = await prisma.e2eeDeviceKeyRequest.findFirst({
        where: { id: requestId, userId, sessionId },
        select: {
            approverDeviceId: true,
            akVersion: true,
            envelope: true,
            signature: true,
            deniedAt: true
        }
    });
    if (!row) return { state: "unknown" };
    if (row.deniedAt) return { state: "denied" };
    if (!row.envelope || !row.signature || !row.akVersion || !row.approverDeviceId)
        return { state: "waiting" };
    return {
        state: "answered",
        transfer: {
            akVersion: row.akVersion,
            approverDeviceId: row.approverDeviceId,
            envelope: Buffer.from(row.envelope).toString("base64url"),
            signature: Buffer.from(row.signature).toString("base64url")
        }
    };
}

/** The requests waiting for an answer, other than the caller's own session's, newest first. */
export async function pending(
    userId: string,
    sessionId: string,
    now = new Date()
): Promise<RequestView[]> {
    const rows = await prisma.e2eeDeviceKeyRequest.findMany({
        where: {
            userId,
            sessionId: { not: sessionId },
            answeredAt: null,
            deniedAt: null,
            expiresAt: { gt: now }
        },
        orderBy: { createdAt: "desc" },
        take: MAX_OPEN_REQUESTS,
        select: {
            id: true,
            newDeviceId: true,
            publicKey: true,
            origin: true,
            createdAt: true,
            sessionId: true
        }
    });
    // A request whose session is gone has nobody left to receive the key.
    const live = new Set(
        (
            await prisma.session.findMany({
                where: { id: { in: rows.map((row) => row.sessionId) }, expiresAt: { gt: now } },
                select: { id: true }
            })
        ).map((row) => row.id)
    );
    return rows
        .filter((row) => live.has(row.sessionId))
        .map((row) => ({
            requestId: row.id,
            newDeviceId: row.newDeviceId,
            publicKey: new Uint8Array(row.publicKey),
            origin: row.origin,
            createdAt: row.createdAt
        }));
}

/** A device handed the key lately, as the account's other devices announce it. */
export interface AddedView {
    readonly requestId: string;
    readonly origin: string;
    readonly answeredAt: Date;
}

/**
 * Retired (BUG-0318): a new device's sign-in alert is the one notice the
 * account gets, so no browser shows "New device added" any more. Kept, always
 * empty, for a tab still running the page from before.
 */
export async function added(_userId: string, _sessionId: string): Promise<AddedView[]> {
    return [];
}

/**
 * The account key sealed to a request, from a device holding it. The first
 * answer wins. In strict mode the answer carries the code the person compared,
 * which the server checks against the key it relayed - an older client that
 * would answer on its own is refused there too.
 */
export async function answer(
    userId: string,
    sessionId: string,
    requestId: string,
    transfer: QrKeyTransfer,
    confirmedCode?: string
): Promise<void> {
    const row = await prisma.e2eeDeviceKeyRequest.findFirst({
        where: { id: requestId, userId, sessionId: { not: sessionId } },
        select: { newDeviceId: true, publicKey: true, sessionId: true, origin: true }
    });
    if (!row) throw new HandoverRefusal("unknown");
    const strict = (await serverMode(userId)) === "strict";
    if (strict) {
        const code = await handover.handoverCode(
            await offerCommitment(requestId, row.newDeviceId, new Uint8Array(row.publicKey))
        );
        if (confirmedCode !== code) throw new HandoverRefusal("code");
    }
    const written = await prisma.e2eeDeviceKeyRequest.updateMany({
        where: { id: requestId, userId, answeredAt: null, deniedAt: null },
        data: {
            approverDeviceId: transfer.approverDeviceId,
            akVersion: transfer.akVersion,
            envelope: Buffer.from(transfer.envelope, "base64url"),
            signature: Buffer.from(transfer.signature, "base64url"),
            answeredAt: new Date()
        }
    });
    if (written.count === 0) throw new HandoverRefusal("answered");
    // Strict told the account it was waiting; approved, that same notice now says it reads the
    // encrypted chats, rather than "waiting" for good. Not back to unread: somebody just approved it.
    if (
        strict &&
        (await notifyNewDevice(userId, row.origin, new Date(), false, row.sessionId, false))
    )
        await markAnnounced(userId, row.sessionId, new Date());
    announce(userId);
}

/** "Not mine": the request is closed with no key; the device says so and offers nothing automatic. */
export async function deny(userId: string, sessionId: string, requestId: string): Promise<void> {
    const written = await prisma.e2eeDeviceKeyRequest.updateMany({
        where: {
            id: requestId,
            userId,
            sessionId: { not: sessionId },
            answeredAt: null,
            deniedAt: null
        },
        data: { deniedAt: new Date() }
    });
    if (written.count === 0) throw new HandoverRefusal("unknown");
    announce(userId);
}

/**
 * "It's mine" on the "New device added" notice: kept for the account, so no
 * other browser of it shows the notice again, and for the session, so no later
 * request of that device does either. Only from another session of the
 * account, like Remove.
 */
export async function keep(
    userId: string,
    sessionId: string,
    requestId: string,
    now = new Date()
): Promise<void> {
    const row = await prisma.e2eeDeviceKeyRequest.findFirst({
        where: { id: requestId, userId, sessionId: { not: sessionId } },
        select: { sessionId: true }
    });
    if (!row) throw new HandoverRefusal("unknown");
    await markAnnounced(userId, row.sessionId, now);
    announce(userId);
}

/**
 * "Remove" on the "New device added" notice: the request's session ends, which
 * retires its sealed-chat device and, when it had been handed the key, asks the
 * account for a rotation (`sessionsEnded`). Only from another session of the
 * same account, as ending it from the sessions list is.
 */
export async function remove(userId: string, sessionId: string, requestId: string): Promise<void> {
    const row = await prisma.e2eeDeviceKeyRequest.findFirst({
        where: { id: requestId, userId, sessionId: { not: sessionId } },
        select: { sessionId: true }
    });
    if (!row) throw new HandoverRefusal("unknown");
    await prisma.e2eeDeviceKeyRequest.updateMany({
        where: { id: requestId, userId, answeredAt: null, deniedAt: null },
        data: { deniedAt: new Date() }
    });
    const { revokeUserSession } = await import("@/lib/session-directory");
    await revokeUserSession(userId, row.sessionId);
    await sessionsEnded(userId);
    announce(userId);
}

/**
 * Sessions ended (signed out, ended from the sessions list, by an
 * administrator): their sealed-chat devices are retired at once, so every group
 * drops them at its next send and nobody adds them again, and their open
 * requests go. A session that had been handed the account key leaves the
 * account a rotation to do - the only thing that stops it opening what is
 * sealed to the account key from then on - so Security asks for one. The
 * account's open screens are told only when a device was retired.
 */
export async function sessionsEnded(userId: string): Promise<void> {
    try {
        const now = new Date();
        const [devices, requests] = await Promise.all([
            prisma.mlsDevice.findMany({
                where: { userId, sessionId: { not: null } },
                select: { device: true, sessionId: true }
            }),
            prisma.e2eeDeviceKeyRequest.findMany({
                where: { userId },
                select: { sessionId: true, answeredAt: true }
            })
        ]);
        const named = [
            ...new Set([
                ...devices.map((row) => row.sessionId!),
                ...requests.map((row) => row.sessionId)
            ])
        ];
        if (!named.length) return;
        const open = new Set(
            (
                await prisma.session.findMany({
                    where: { id: { in: named }, expiresAt: { gt: now } },
                    select: { id: true }
                })
            ).map((row) => row.id)
        );
        const ended = named.filter((id) => !open.has(id));
        if (!ended.length) return;
        const gone = devices.filter((row) => !open.has(row.sessionId!)).map((row) => row.device);
        const handed = requests.some((row) => row.answeredAt && !open.has(row.sessionId));
        await prisma.$transaction([
            prisma.mlsKeyPackage.deleteMany({ where: { userId, device: { in: gone } } }),
            prisma.mlsDevice.deleteMany({ where: { userId, device: { in: gone } } }),
            prisma.e2eeDeviceKeyRequest.deleteMany({ where: { userId, sessionId: { in: ended } } })
        ]);
        // Announced whatever the rotation request does: the rows are gone, so no later run would.
        try {
            if (handed) await requestRotation(userId);
        } finally {
            if (gone.length) announceDeviceRemoval(userId);
        }
    } catch (caught) {
        // The sessions are gone either way; their devices then retire by the session check in `retiredDevices`.
        console.error("polaris: could not retire the devices of ended sessions:", caught);
    }
}
