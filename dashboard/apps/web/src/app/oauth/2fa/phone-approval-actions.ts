"use server";

/**
 * Asking the account's phone to approve this sign-in, and asking how it went.
 *
 * Both act only on the challenge this browser's own signed cookie names: nothing
 * here accepts an account, so neither can be pointed at somebody else's sign-in.
 * The request is rate limited per account and per challenge (each one buzzes a
 * phone); the poll per challenge.
 */

import { z } from "zod";
import { askSignedInDevices, canApproveFromBrowser } from "@/lib/device-approval";
import { rateLimit } from "@/lib/rate-limit-service";
import { challengeIdentifier, pendingTwoFactorUserId } from "@/lib/two-factor-challenge";
import {
    collectApproval,
    phoneCanApprove,
    type ApprovalState
} from "@/lib/mobile/sign-in-approval";
import { createHash } from "node:crypto";

export type PhoneApprovalRequest =
    | { ok: true; id: string; matchNumber: number }
    | { ok: false; reason: "unavailable" | "tooMany" };

const approvalIdSchema = z.string().uuid();

function challengeKey(identifier: string): string {
    return createHash("sha256").update(identifier).digest("hex").slice(0, 32);
}

export async function requestPhoneApprovalAction(): Promise<PhoneApprovalRequest> {
    const [identifier, userId] = await Promise.all([challengeIdentifier(), pendingTwoFactorUserId()]);
    if (
        !identifier ||
        !userId ||
        !((await phoneCanApprove(userId)) || (await canApproveFromBrowser(userId)))
    )
        return { ok: false, reason: "unavailable" };
    const perChallenge = await rateLimit(
        `phone-approval:challenge:${challengeKey(identifier)}`,
        3,
        10 * 60_000
    );
    if (!perChallenge.ok) return { ok: false, reason: "tooMany" };
    const asked = await askSignedInDevices({ userId, identifier, purpose: "second-factor" });
    return asked.ok
        ? { ok: true, id: asked.id, matchNumber: asked.matchNumber }
        : { ok: false, reason: "tooMany" };
}

export async function phoneApprovalStatusAction(id: unknown): Promise<ApprovalState> {
    const parsed = approvalIdSchema.safeParse(id);
    const identifier = await challengeIdentifier();
    if (!parsed.success || !identifier) return { state: "expired" };
    const allowed = await rateLimit(`phone-approval:poll:${challengeKey(identifier)}`, 90, 60_000);
    if (!allowed.ok) return { state: "pending" };
    return collectApproval(identifier, parsed.data);
}
