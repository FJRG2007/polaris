/**
 * "Send it to my devices", on a sign-in screen that shows a code.
 *
 * The screen is anonymous until somebody answers its code, so nothing could be
 * told about it. Here the person names their account, and every device signed in
 * to it gets a notice that opens the code's own approval screen. Approving is
 * the same act as typing the code there (PIN, key requirement, restrictions),
 * plus picking the number the asking screen shows.
 *
 * The answer never depends on whether the account exists: the same number, the
 * same limits counted on what was typed, and everything that only happens for a
 * real account runs after the answer has gone. The code is not claimed for the
 * account either, or claiming it from a second account would tell.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { describeDevice } from "@polaris/core";
import { recordAudit } from "@/lib/audit-service";
import { createHash, randomInt } from "node:crypto";
import { rateLimit } from "@/lib/rate-limit-service";
import { notify } from "@/lib/notifications/dispatch";
import { approximatePlace } from "@/lib/device-approval";
import { wordsFor } from "@/lib/notifications/notice-words";
import { resolveCondition } from "@/lib/notification-service";
import { announceCodeNotice, approvalResting, requestCodeApproval } from "@/lib/mobile/sign-in-approval";

const IP_LIMIT = 10;
/** Each send rings every device the account has. */
const ACCOUNT_LIMIT = 5;
const WINDOW_MS = 10 * 60_000;

export const codeNoticeKey = (userId: string) => `signin-code:${userId}`;

export type SendCodeResult =
    | { ok: true; matchNumber: number }
    | { ok: false; reason: "tooMany" | "expired" | "invalid" | "unavailable" };

/** Who asked to be told: an address typed on the screen, or the session already on it. */
export type SendTarget = { email: string } | { userId: string };

async function accountFor(target: SendTarget): Promise<string | null> {
    if ("userId" in target) return target.userId;
    const user = await prisma.user.findUnique({ where: { email: target.email }, select: { id: true } });
    if (user) return user.id;
    const alternate = await prisma.userEmail.findFirst({
        where: { email: target.email, verifiedAt: { not: null } },
        select: { userId: true }
    });
    return alternate?.userId ?? null;
}

export async function sendCodeToDevices(input: {
    deviceCode: string;
    target: SendTarget;
    ip: string | null;
}): Promise<SendCodeResult> {
    const byIp = await rateLimit(`device-code-send:ip:${input.ip ?? "unknown"}`, IP_LIMIT, WINDOW_MS);
    if (!byIp.ok) return { ok: false, reason: "tooMany" };
    // Counted on what was typed, before any lookup, so it says nothing about accounts.
    const named = "userId" in input.target ? input.target.userId : input.target.email;
    const byAccount = await rateLimit(
        `device-code-send:account:${createHash("sha256").update(named).digest("hex")}`,
        ACCOUNT_LIMIT,
        WINDOW_MS
    );
    if (!byAccount.ok) return { ok: false, reason: "tooMany" };

    const code = await prisma.deviceCode.findUnique({
        where: { deviceCode: input.deviceCode },
        select: {
            userCode: true,
            status: true,
            expiresAt: true,
            requestIp: true,
            requestUserAgent: true,
            requestUserAgentBrands: true,
            requestUserAgentPlatform: true
        }
    });
    if (!code || code.status !== "pending" || code.expiresAt <= new Date())
        return { ok: false, reason: "expired" };

    const matchNumber = randomInt(10, 100);
    const userId = await accountFor(input.target);
    if (userId) {
        void deliver(userId, code, matchNumber).catch((error: unknown) => {
            console.error("polaris: a sign-in code was not sent to its account:", error);
        });
    }
    return { ok: true, matchNumber };
}

async function deliver(
    userId: string,
    code: {
        userCode: string;
        expiresAt: Date;
        requestIp: string | null;
        requestUserAgent: string | null;
        requestUserAgentBrands: string | null;
        requestUserAgentPlatform: string | null;
    },
    matchNumber: number
): Promise<void> {
    if (await approvalResting(userId)) return;
    const device = code.requestUserAgent
        ? describeDevice(code.requestUserAgent, code.requestUserAgentBrands, code.requestUserAgentPlatform)
        : null;
    const ip = code.requestIp;
    const place = await approximatePlace(ip);
    const { id } = await requestCodeApproval({
        userId,
        userCode: code.userCode,
        matchNumber,
        expiresAt: code.expiresAt,
        device,
        ip,
        place
    });
    const path = `/account/scan?code=${encodeURIComponent(code.userCode)}`;
    announceCodeNotice({ kind: "code", userId, id, device, ip, place, path, expiresAt: code.expiresAt });
    const t = await wordsFor(userId, "notices");
    // A newer code is a new notice and rings again, so the earlier one is closed first.
    await resolveCondition(codeNoticeKey(userId), { userIds: [userId] });
    await notify({
        userId,
        event: "account.signin",
        title: t("signInRequest.title"),
        body: [device, place, ip].filter(Boolean).join(" - "),
        href: path,
        actionRequired: true,
        condition: codeNoticeKey(userId),
        push: { tag: codeNoticeKey(userId), requireInteraction: true }
    });
    await recordAudit({
        actorId: userId,
        action: "account.signin.code-sent",
        targetType: "sign-in-approval",
        targetId: id,
        metadata: { ip }
    });
}
