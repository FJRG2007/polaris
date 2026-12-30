/**
 * "Is this you?" answered on a device already signed in: number matching from the
 * browser, over the same requests the phone app answers
 * (`lib/mobile/sign-in-approval`).
 *
 * The waiting screen shows one number; the signed-in device lists three on
 * Account > Sessions and is told by a notification. Picking the right one takes
 * the quick-unlock PIN, as letting anybody in does; refusing takes nothing.
 *
 * Server-only.
 */

import { auth } from "@/lib/auth";
import { prisma } from "@polaris/db";
import { locate } from "@/lib/ip-location";
import { describeDevice } from "@polaris/core";
import { recordAudit } from "@/lib/audit-service";
import { rateLimit } from "@/lib/rate-limit-service";
import { newDeviceRefusal } from "@/lib/device-grace";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import { resolveCondition } from "@/lib/notification-service";
import { clientIp, clientUserAgent } from "@/lib/request-context";
import { getUserSecurity, sessionMeetsKeyRequirement, verifyQuickPin } from "@polaris/auth";
import {
    approvalResting,
    decideApproval,
    matchChoices,
    requestApproval,
    type ApprovalPurpose,
    type DecisionOutcome
} from "@/lib/mobile/sign-in-approval";

/** Prompts one account may be sent: each one rings its devices. */
const ASK_LIMIT = 10;
const ASK_WINDOW_MS = 10 * 60_000;
/** PIN guesses, shared with Account > Sessions. */
const PIN_LIMIT = 5;
const PIN_WINDOW_MS = 15 * 60_000;
/** The prompt goes out without a place rather than wait on a slow lookup. */
const PLACE_WAIT_MS = 1_500;
/** Signed-in sessions looked at for one opened with a key. */
const KEY_SESSIONS = 5;

const noticeKey = (userId: string) => `signin-request:${userId}`;

/** "Madrid, Spain", or whatever part of it is known, or null. */
export async function approximatePlace(ip: string | undefined | null): Promise<string | null> {
    if (!ip) return null;
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), PLACE_WAIT_MS));
    const geo = await Promise.race([locate(ip).catch(() => null), timeout]);
    if (!geo) return null;
    return [geo.city, geo.country].filter(Boolean).join(", ") || null;
}

/**
 * Whether this account has a signed-in browser that could answer: a PIN to
 * confirm with, a session that is through every gate, and approval not resting
 * after wrong picks. `needsKey` asks for a session that itself meets the passkey
 * requirement.
 */
export async function canApproveFromBrowser(
    userId: string,
    options: { exceptSessionId?: string; needsKey?: boolean } = {}
): Promise<boolean> {
    if (!(await getUserSecurity(userId)).hasPin || (await approvalResting(userId))) return false;
    const sessions = await prisma.sessionState.findMany({
        where: {
            userId,
            approval: "approved",
            stepUp: null,
            signInIncomplete: false,
            session: { expiresAt: { gt: new Date() } },
            ...(options.exceptSessionId ? { sessionId: { not: options.exceptSessionId } } : {})
        },
        orderBy: { lastSeenAt: "desc" },
        take: options.needsKey ? KEY_SESSIONS : 1,
        select: { sessionId: true }
    });
    if (!options.needsKey) return sessions.length > 0;
    for (const { sessionId } of sessions)
        if (await sessionMeetsKeyRequirement(sessionId)) return true;
    return false;
}

/** Tells the account's devices that a sign-in is waiting. Never fails. */
export async function announceSignInRequest(userId: string, origin: string): Promise<void> {
    try {
        const t = await wordsFor(userId, "notices");
        await notify({
            userId,
            event: "account.signin",
            title: t("signInRequest.title"),
            body: origin,
            href: "/account/sessions",
            actionRequired: true,
            condition: noticeKey(userId),
            resurface: true,
            // Every request is a new prompt to answer within two minutes, even
            // while an earlier notice is still open.
            remind: true,
            push: { tag: noticeKey(userId), requireInteraction: true }
        });
    } catch (error) {
        console.error("polaris: a sign-in request was not announced:", error);
    }
}

export type AskResult = { ok: true; id: string; matchNumber: number } | { ok: false };

/** Asks the account's signed-in devices about the request this browser is making. */
export async function askSignedInDevices(input: {
    userId: string;
    identifier: string;
    purpose: ApprovalPurpose;
    ip?: string | null;
    userAgent?: string | null;
}): Promise<AskResult> {
    const allowed = await rateLimit(`device-approval:user:${input.userId}`, ASK_LIMIT, ASK_WINDOW_MS);
    if (!allowed.ok || (await approvalResting(input.userId))) return { ok: false };
    const userAgent = input.userAgent ?? (await clientUserAgent());
    const ip = input.ip ?? (await clientIp()) ?? null;
    const device = userAgent ? describeDevice(userAgent) : null;
    const place = await approximatePlace(ip);
    const { id, matchNumber } = await requestApproval({
        userId: input.userId,
        identifier: input.identifier,
        purpose: input.purpose,
        device,
        ip,
        place
    });
    await announceSignInRequest(input.userId, [device, ip, place].filter(Boolean).join(" - "));
    await recordAudit({
        actorId: input.userId,
        action: "account.device-approval.requested",
        targetType: "sign-in-approval",
        targetId: id,
        metadata: { purpose: input.purpose, ip }
    });
    return { ok: true, id, matchNumber };
}

/** One request as a signed-in device is shown it. */
export interface SignInRequest {
    readonly id: string;
    readonly purpose: ApprovalPurpose;
    readonly device: string | null;
    readonly ip: string | null;
    readonly place: string | null;
    readonly choices: number[];
}

export async function listSignInRequests(userId: string): Promise<SignInRequest[]> {
    const rows = await prisma.signInApproval.findMany({
        where: { userId, status: "pending", expiresAt: { gt: new Date() } },
        select: { id: true, purpose: true, device: true, ip: true, place: true, matchNumber: true },
        orderBy: { createdAt: "desc" },
        take: 5
    });
    return rows.flatMap(({ matchNumber, purpose, ...row }) =>
        matchNumber === null
            ? []
            : [{ ...row, purpose: purpose as ApprovalPurpose, choices: matchChoices(row.id, matchNumber) }]
    );
}

export type BrowserDecision =
    | { ok: true; outcome: DecisionOutcome }
    | { ok: false; reason: "tooMany" | "noPin" | "wrongPin" | "refused"; message?: string };

/**
 * A signed-in browser's answer. The caller has resolved a session that is through
 * every gate; `userId` and `sessionId` are that session's, never the client's.
 */
export async function decideFromBrowser(
    user: { id: string; sessionId: string },
    answer: { id: string; approve: boolean; picked: number | null; pin: string }
): Promise<BrowserDecision> {
    if (answer.approve) {
        const blocked = await newDeviceRefusal(user);
        if (blocked) return { ok: false, reason: "refused", message: blocked };
        if (!(await rateLimit(`signin-approval:${user.id}`, PIN_LIMIT, PIN_WINDOW_MS)).ok)
            return { ok: false, reason: "tooMany" };
        if (!(await getUserSecurity(user.id)).hasPin) return { ok: false, reason: "noPin" };
        if (!(await verifyQuickPin(auth, user.id, answer.pin)))
            return { ok: false, reason: "wrongPin" };
        if (answer.picked === null) return { ok: false, reason: "refused" };
    }
    const outcome = await decideApproval(
        user.id,
        answer.id,
        answer.approve ? "approve" : "deny",
        answer.picked,
        user.sessionId
    );
    await resolveCondition(noticeKey(user.id), { userIds: [user.id] });
    await recordAudit({
        actorId: user.id,
        action: `account.device-approval.${outcome}`,
        targetType: "sign-in-approval",
        targetId: answer.id,
        sessionId: user.sessionId
    });
    return { ok: true, outcome };
}
