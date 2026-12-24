"use server";

/**
 * "Verify a message": check a pasted message receipt for the signed-in account.
 *
 * Only ever for the session's own account, and throttled per account, since a
 * check is the one way anybody could probe a token. Every token that is not
 * this account's - forged, altered, somebody else's - gets the same answer
 * (`lib/receipts/verify.ts`).
 */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { verifyReceipt, type ReceiptVerdict } from "@/lib/receipts/verify";

/** Checks per account in one window: plenty for pasting a few messages, too few to probe. */
const CHECK_LIMIT = 20;
const CHECK_WINDOW_MS = 10 * 60 * 1000;

/** A pasted receipt: the token, its grouped form, or a whole line or link around it. */
const pastedReceipt = z.string().trim().min(1).max(2_000);

export type ReceiptCheckResult = ReceiptVerdict | { readonly error: string };

export async function verifyReceiptAction(input: unknown): Promise<ReceiptCheckResult> {
    const user = await requireUser();
    const t = await getTranslations("accountSecurity");
    const parsed = pastedReceipt.safeParse(input);
    if (!parsed.success) return { error: t("receipts.errors.empty") };
    const throttle = await rateLimit(`receipt-check:${user.id}`, CHECK_LIMIT, CHECK_WINDOW_MS);
    if (!throttle.ok) {
        return {
            error: t("errors.tooManyAttempts", {
                minutes: Math.ceil(throttle.retryAfterMs / 60000)
            })
        };
    }
    return verifyReceipt(user.id, parsed.data);
}
