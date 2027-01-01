/**
 * Signing in by scanning the code on the sign-in screen.
 *
 * Three parties meet here. The sign-in screen opens a code and waits on it. A
 * phone that is already signed in scans it, is told what is asking, and answers
 * with the quick-unlock PIN. The waiting screen's next poll spends the approval
 * and comes back holding a session.
 *
 * What makes it safe is not the code - that is on display in whatever room the
 * screen is in - but the two things the person answering must have: a session
 * that is already trusted, and the PIN. It is the same bar as allowing a waiting
 * sign-in from Account > Sessions, and deliberately so; this only removes the
 * step where somebody has to go and find that screen.
 *
 * No second-factor challenge follows, and that is not a hole: an authenticator
 * code proves the person has the phone, while this proves they have the phone AND
 * a session on it AND the PIN. An account with the authenticator armed is treated
 * the same way when it allows a waiting sign-in from Account > Sessions.
 *
 * The session the exchange issues is left to the ordinary guard: the account's
 * network rules are evaluated on its first request like any other sign-in. The
 * one thing it is spared is the "approve new sign-ins" gate, which it has just
 * satisfied in person - a pass is left behind for that, bound to the address that
 * asked and good once.
 */

import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@polaris/db";
import { locate } from "@/lib/ip-location";
import { headers } from "next/headers";
import { setOwnedCookie } from "@/lib/host-cookies";
import { recordAudit } from "@/lib/audit-service";
import { appBaseUrl } from "@/lib/domain-service";
import { rateLimit } from "@/lib/rate-limit-service";
import { owesPhishingResistantSignIn } from "@/lib/instance-security";
import { sessionDeviceLabels } from "@/lib/session-device";
import { restrictionHoursLeft, spamRestrictionFor } from "@/lib/chat/spam-restriction";
import { describeDevice, QR_SIGN_IN_PATH, type QrSignInDecision } from "@polaris/core";
import {
    clientHost,
    clientIp,
    clientUserAgent,
    clientUserAgentBrands,
    clientUserAgentPlatform
} from "@/lib/request-context";
import {
    beginSessionRotation,
    claimDeviceCode,
    decideDeviceCode,
    exchangeDeviceCode,
    getUserSecurity,
    noteSignInAuthorizer,
    openDeviceCode,
    verifyQuickPin
} from "@polaris/auth";
import { readerWords } from "@/lib/i18n/reader-words";
import { sealedChatServed } from "@/lib/chat/e2ee/flag";
import { codeNoticeKey } from "@/lib/device-code-notify";
import { resolveCondition } from "@/lib/notification-service";
import { matchChoices, pendingCodeApproval, settleCodeApproval } from "@/lib/mobile/sign-in-approval";
import { qrKeyOfferSchema, qrKeyTransferSchema, type QrKeyTransfer } from "@polaris/core";

/** How many codes one address may open before it is asked to slow down. Loose
 *  enough for a household behind one address reloading the sign-in screen,
 *  tight enough that nobody fills the table from outside. */
const OPEN_LIMIT = 30;
const OPEN_WINDOW_MS = 10 * 60 * 1000;

/** Guess-throttling for the PIN, matching the one on Account > Sessions: it is
 *  the same short secret standing in front of the same decision. */
const APPROVAL_LIMIT = 5;
const APPROVAL_WINDOW_MS = 15 * 60 * 1000;

/** The two entries the log keeps about a scanned code, named once so the write
 *  below and the history above cannot disagree about what to look for. */
const QR_APPROVED = "account.signin.qr-approved";
const QR_DENIED = "account.signin.qr-denied";

/** What the sign-in screen needs to show a code and wait on it. */
export interface QrSignInCode {
    /** Encoded in the QR. Opens the answering screen with the code filled in. */
    readonly url: string;
    /** Shown under the QR, for a phone that cannot reach the address in the link. */
    readonly userCode: string;
    /** The waiting screen's own secret, sent back on every poll. */
    readonly deviceCode: string;
    readonly expiresAt: string;
    /** How long the code lives from the moment it was opened. Measured on the
     *  server so the screen can renew it on time even when its own clock is off. */
    readonly lifetimeMs: number;
    readonly pollMs: number;
}

/** Where a waiting code stands, as the sign-in screen sees it. */
export type QrSignInStatus = "pending" | "approved" | "denied" | "expired";

/** A scanned code as the person answering it is shown it. */
export interface QrSignInRequest {
    readonly userCode: string;
    /** The browser asking, from its user-agent. A label, never a decision. */
    readonly device: string;
    /** Address and country, when they were recorded, on their own: the device
     *  has its own line here, unlike the one-line origin a notification carries. */
    readonly origin: string;
    /** Which of this deployment's names the sign-in screen was opened on. */
    readonly host: string | null;
    readonly requestedAt: string;
    readonly expiresAt: string;
    /** Chat end-to-end encryption (internal flag only): the waiting browser's
     *  ephemeral public key, base64url, for the answering device to seal the
     *  account key to. Absent while the flag is off. */
    readonly keyOffer?: string;
    /** Sent to this account's devices: the numbers to pick the screen's from. */
    readonly choices?: readonly number[];
    /** Roughly where it is asking from, when the request was sent here. */
    readonly place?: string;
}

/** What an approved poll hands the waiting browser besides its session, while
 *  the internal flag is on: the sealed account key, as the approver sent it. */
export interface QrKeyDelivery {
    readonly userId: string;
    readonly flowId: string;
    readonly transfer: QrKeyTransfer;
}

/**
 * Open a code for a sign-in screen. Throttled per address: opening one is
 * unauthenticated by nature - nobody has said who they are yet - so it is the
 * one step that a stranger can reach at all.
 */
export async function openSignInCode(
    /** Chat end-to-end encryption (internal flag): the waiting browser's
     *  ephemeral public key. Ignored while the flag is off or when malformed. */
    keyOffer?: unknown
): Promise<{ code?: QrSignInCode; error?: string }> {
    const ip = await clientIp();
    const throttle = await rateLimit(`qr-signin:${ip ?? "unknown"}`, OPEN_LIMIT, OPEN_WINDOW_MS);
    if (!throttle.ok)
        return { error: (await readerWords("api"))("refusals.qrSignIn.tooManyCodes") };

    // A code nobody came back for is dead weight the moment it expires, and codes
    // are opened far more often than they are answered. Clearing them here keeps
    // the table bounded without a scheduled job that would exist for this alone.
    await prisma.deviceCode.deleteMany({ where: { expiresAt: { lt: new Date() } } });

    const issued = await openDeviceCode(auth);
    const [userAgent, brands, platform, host] = await Promise.all([
        clientUserAgent(),
        clientUserAgentBrands(),
        clientUserAgentPlatform(),
        clientHost()
    ]);
    // Recorded against the code rather than passed through it: what the person
    // approving is shown has to come from the request that opened the code, not
    // from anything the screen could put in the link.
    await prisma.deviceCode.update({
        where: { deviceCode: issued.deviceCode },
        data: {
            requestIp: ip ?? null,
            requestUserAgent: userAgent ?? null,
            requestUserAgentBrands: brands ?? null,
            requestUserAgentPlatform: platform ?? null,
            requestHost: host ?? null,
            ...keyOfferData(keyOffer, await sealedChatServed())
        }
    });

    const base = await appBaseUrl();
    return {
        code: {
            url: `${base}${QR_SIGN_IN_PATH}?code=${encodeURIComponent(issued.userCode)}`,
            userCode: issued.userCode,
            deviceCode: issued.deviceCode,
            expiresAt: issued.expiresAt.toISOString(),
            lifetimeMs: Math.max(0, issued.expiresAt.getTime() - Date.now()),
            pollMs: issued.pollIntervalMs
        }
    };
}

/**
 * Ask whether a waiting code has been answered, and sign the browser in when it
 * has. The session cookies are set on this response, so the caller only has to
 * navigate once this reports back approved.
 */
export async function redeemSignInCode(deviceCode: string): Promise<QrSignInStatus> {
    return (await redeem(deviceCode, false)).status;
}

/**
 * The same poll, also handing over the sealed account key the approving device
 * left, in the response that carries the session. Read in the same step that
 * spends the row, so it is delivered once and to the browser holding the
 * device code. With the internal flag off it is exactly `redeemSignInCode`.
 */
export async function redeemSignInCodeWithKeys(
    deviceCode: string
): Promise<{ status: QrSignInStatus; keys: QrKeyDelivery | null }> {
    return redeem(deviceCode, await sealedChatServed());
}

async function redeem(
    deviceCode: string,
    withKeys: boolean
): Promise<{ status: QrSignInStatus; keys: QrKeyDelivery | null }> {
    // Read before the exchange: it consumes the row, and the pass below has to be
    // left for the right account before the session that spends it exists.
    const waiting: {
        userId: string | null;
        status: string;
        userCode?: string;
        e2eeApproval?: string | null;
    } | null = await prisma.deviceCode.findUnique({
        where: { deviceCode },
        select: withKeys
            ? { userId: true, status: true, userCode: true, e2eeApproval: true }
            : { userId: true, status: true }
    });
    if (!waiting) return { status: "expired", keys: null };
    if (waiting.status === "approved" && waiting.userId) {
        await beginSessionRotation(waiting.userId, (await clientIp()) ?? null);
    }

    const exchange = await exchangeDeviceCode(auth, deviceCode, await headers());
    if (exchange.status !== "approved") return { status: exchange.status, keys: null };

    // Under the names this request's transport calls for (lib/host-cookies).
    for (const cookie of exchange.cookies)
        await setOwnedCookie(cookie.name, cookie.value, cookie.options);
    return { status: "approved", keys: withKeys ? keyDelivery(waiting) : null };
}

/** The offer column for a code being opened, when the flag is on and it parses. */
function keyOfferData(keyOffer: unknown, served: boolean): { e2eeOffer?: Buffer } {
    if (!served || keyOffer === undefined) return {};
    const parsed = qrKeyOfferSchema.safeParse(keyOffer);
    return parsed.success ? { e2eeOffer: Buffer.from(parsed.data, "base64url") } : {};
}

function keyDelivery(row: {
    userId: string | null;
    userCode?: string;
    e2eeApproval?: string | null;
}): QrKeyDelivery | null {
    if (!row.userId || !row.userCode || !row.e2eeApproval) return null;
    const parsed = qrKeyTransferSchema.safeParse(readJson(row.e2eeApproval));
    return parsed.success
        ? { userId: row.userId, flowId: row.userCode, transfer: parsed.data }
        : null;
}

/**
 * The waiting sign-in behind a scanned code, for the person deciding on it.
 * Returns null when there is nothing to decide - unknown, expired, already
 * answered, or claimed by another account - which are one answer on purpose: the
 * code is a short string somebody could have typed at a guess.
 */
export async function describeSignInCode(
    userCode: string,
    userId: string
): Promise<QrSignInRequest | null> {
    const served = await sealedChatServed();
    const row = await prisma.deviceCode.findUnique({
        where: { userCode },
        select: {
            userCode: true,
            userId: true,
            status: true,
            expiresAt: true,
            createdAt: true,
            requestIp: true,
            requestUserAgent: true,
            requestUserAgentBrands: true,
            requestUserAgentPlatform: true,
            requestHost: true,
            ...(served ? { e2eeOffer: true } : {})
        }
    });
    if (!row || row.status !== "pending" || row.expiresAt <= new Date()) return null;
    if (row.userId && row.userId !== userId) return null;
    // Where the sign-in is coming from is most of what this decision rests on, so
    // the address is resolved to a country here rather than shown as digits.
    const country = row.requestIp ? (await locate(row.requestIp)).countryCode : null;
    const asked = await pendingCodeApproval(userId, userCode);
    return {
        ...(asked ? { choices: matchChoices(asked.id, asked.matchNumber) } : {}),
        ...(asked?.place ? { place: asked.place } : {}),
        userCode: row.userCode,
        device: describeDevice(
            row.requestUserAgent,
            row.requestUserAgentBrands,
            row.requestUserAgentPlatform
        ),
        origin: [row.requestIp, country].filter(Boolean).join(" - ") || "Unknown",
        host: row.requestHost,
        requestedAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        ...keyOfferOf(row as { e2eeOffer?: Uint8Array | null }, served)
    };
}

function keyOfferOf(
    row: { e2eeOffer?: Uint8Array | null },
    served: boolean
): { keyOffer?: string } {
    if (!served || !row.e2eeOffer) return {};
    return { keyOffer: Buffer.from(row.e2eeOffer).toString("base64url") };
}

/** One code this account has answered, as the history lists it. */
export interface QrSignInAnswer {
    readonly id: string;
    readonly at: string;
    readonly allowed: boolean;
    /** The browser that was asking to be let in, as it was described then. */
    readonly device: string;
    /** Its address and country, as one line, or null when neither was recorded. */
    readonly origin: string | null;
    /** Which of this deployment's names its sign-in screen was on. */
    readonly host: string | null;
    /** The device that read the code. Null for an answer given before Polaris
     *  recorded which one it was, and for one whose session has since ended
     *  without leaving a label. */
    readonly scannedOn: string | null;
    /** Whether the device that read it is the one reading this page. */
    readonly here: boolean;
}

/** What one of these entries carries. Stored by Polaris, but parsed rather than
 *  trusted: it is a JSON column that has changed shape once already. */
const answerMetadata = z.object({
    device: z.string().optional(),
    origin: z.string().optional(),
    host: z.string().nullish(),
    scannedOn: z.string().optional()
});

/**
 * The codes this account has answered, newest first.
 *
 * From the activity log rather than from the codes themselves: a code is deleted
 * the moment it is spent or expires, so the row that would answer "what have I
 * let in?" is gone by the time anybody asks. The log is what outlives it, and it
 * already carries what the person answering was shown at the time.
 *
 * An entry written before the scanning device was named falls back to whatever
 * that session is called now, which is nothing once it has ended - and the screen
 * says so rather than implying the scan came from nowhere.
 */
export async function listQrSignInAnswers(
    userId: string,
    currentSessionId: string,
    limit = 20
): Promise<QrSignInAnswer[]> {
    const rows = await prisma.auditLog.findMany({
        where: { actorId: userId, action: { in: [QR_APPROVED, QR_DENIED] } },
        orderBy: { at: "desc" },
        take: limit,
        select: { id: true, action: true, metadata: true, sessionId: true, at: true }
    });
    if (rows.length === 0) return [];

    const labels = await sessionDeviceLabels(userId);
    return rows.map((row) => {
        const parsed = answerMetadata.safeParse(readJson(row.metadata));
        const meta = parsed.success ? parsed.data : {};
        return {
            id: row.id,
            at: row.at.toISOString(),
            allowed: row.action === QR_APPROVED,
            device: meta.device || "Unknown device",
            origin: meta.origin || null,
            host: meta.host ?? null,
            scannedOn:
                meta.scannedOn ?? (row.sessionId ? (labels.get(row.sessionId) ?? null) : null),
            here: row.sessionId !== null && row.sessionId === currentSessionId
        };
    });
}

/** A stored JSON document, or nothing at all when it will not parse. */
function readJson(raw: string | null): unknown {
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

/**
 * Answer a scanned code.
 *
 * Letting somebody in is the direction that needs proof, so it costs the
 * quick-unlock PIN - an unlocked dashboard someone walked up to must not be
 * enough to sign in a device they are holding. Refusing is free: it only ever
 * closes a door.
 */
export async function decideSignInCode(
    userId: string,
    /** The session answering. Recorded against the sign-in it allows and against
     *  the log entry, so both can say which device gave the answer. */
    bySessionId: string,
    decision: QrSignInDecision
): Promise<{ error?: string; ended?: true }> {
    const request = await describeSignInCode(decision.userCode, userId);
    if (!request) return { error: (await readerWords("api"))("refusals.qrSignIn.codeInvalid") };
    // A code sent to this account is only approved with the number its screen shows.
    const asked = await pendingCodeApproval(userId, decision.userCode);
    if (decision.approve && asked && decision.picked === undefined)
        return { error: (await readerWords("api"))("refusals.qrSignIn.pickNumber") };

    if (decision.approve) {
        const throttle = await rateLimit(
            `qr-approval:${userId}`,
            APPROVAL_LIMIT,
            APPROVAL_WINDOW_MS
        );
        if (!throttle.ok) {
            return {
                error: (await readerWords("accountSecurity"))("errors.tooManyAttempts", {
                    minutes: Math.ceil(throttle.retryAfterMs / 60000)
                })
            };
        }
        if (!(await getUserSecurity(userId)).hasPin) {
            return { error: (await readerWords("api"))("refusals.qrSignIn.pinFirst") };
        }
        if (!(await verifyQuickPin(auth, userId, decision.pin)))
            return { error: (await readerWords("accountSecurity"))("known.wrongPin") };
        // Under an instance that requires a key, what this approval lets in
        // counts as a key sign-in (`keyVouchedBy` in session-guard), so it is only
        // given by a session that meets the requirement itself.
        if (await owesPhishingResistantSignIn(userId, bySessionId)) {
            return { error: (await readerWords("api"))("refusals.qrSignIn.keyFirst") };
        }
        // Linking a device is reaching further, so an account restricted for
        // spam waits (ledger row 24). Signing in on the device itself with the
        // password is untouched: nobody is locked out of their own account.
        const restriction = await spamRestrictionFor(userId).catch(() => null);
        if (restriction) {
            return {
                error: (await readerWords("api"))("refusals.qrSignIn.restricted", {
                    hours: restrictionHoursLeft(restriction)
                })
            };
        }
    }

    // A wrong number refuses the sign-in outright: there is no second guess.
    const mismatch = decision.approve && asked !== null && decision.picked !== asked.matchNumber;
    const approve = decision.approve && !mismatch;

    const store = await headers();
    if (!(await claimDeviceCode(auth, decision.userCode, store))) {
        return { error: (await readerWords("api"))("refusals.qrSignIn.codeInvalid") };
    }
    // What this device is, from the request that is answering: the scan happens
    // here and the session it lets in is written on another device's next request,
    // which has nothing of its own to say about who allowed it. Left before the
    // code is answered rather than after, because the browser waiting on that code
    // is polling: the moment the answer lands it can be handed its session, and a
    // note written after that arrives too late for the session it describes.
    const scanner = describeDevice(
        await clientUserAgent(),
        await clientUserAgentBrands(),
        await clientUserAgentPlatform()
    );
    if (approve)
        await noteSignInAuthorizer(userId, { sessionId: bySessionId, device: scanner });
    // The sealed account key goes on the row before the answer does, for the
    // same reason as the note above: the waiting browser's next poll spends it.
    if (approve)
        await storeKeyTransfer(decision.userCode, bySessionId, decision.keyTransfer, request);

    const result = await decideDeviceCode(auth, decision.userCode, approve, store);
    if (result.error) return result;

    if (asked) {
        const outcome = mismatch ? "mismatch" : approve ? "approved" : "denied";
        await settleCodeApproval(userId, asked.id, outcome, bySessionId);
        await resolveCondition(codeNoticeKey(userId), { userIds: [userId] });
    }

    await recordAudit({
        actorId: userId,
        action: approve ? QR_APPROVED : QR_DENIED,
        targetType: "device-code",
        targetId: decision.userCode,
        sessionId: bySessionId,
        // The sign-in that was answered, as the person answering it saw it. The
        // scanning device is named too rather than left to the session id, which
        // says nothing once that session has ended.
        metadata: {
            device: request.device,
            origin: request.origin,
            host: request.host,
            scannedOn: scanner
        }
    });
    if (!mismatch) return {};
    await recordAudit({
        actorId: userId,
        action: "account.signin.code-mismatch",
        targetType: "device-code",
        targetId: decision.userCode,
        sessionId: bySessionId
    });
    return { error: (await readerWords("api"))("refusals.qrSignIn.wrongNumber"), ended: true };
}

/**
 * Keep the approving device's sealed account key for the waiting browser.
 * Only with the internal flag on, only for a code that carried an offer, and
 * only when the transfer names the session that is answering - the server
 * cannot open it, but it can refuse to relay one sealed in another device's
 * name. Anything short of that stores nothing and the sign-in goes ahead as
 * it always did; the browser gets its key from another lock later.
 */
async function storeKeyTransfer(
    userCode: string,
    bySessionId: string,
    keyTransfer: unknown,
    request: QrSignInRequest
): Promise<void> {
    if (!(await sealedChatServed()) || keyTransfer === undefined || !request.keyOffer) return;
    const parsed = qrKeyTransferSchema.safeParse(keyTransfer);
    if (!parsed.success || parsed.data.approverDeviceId !== bySessionId) return;
    await prisma.deviceCode.update({
        where: { userCode },
        data: { e2eeApproval: JSON.stringify(parsed.data) }
    });
}
