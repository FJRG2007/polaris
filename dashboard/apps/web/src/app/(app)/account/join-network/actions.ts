"use server";

/**
 * Answering a guest device's code. The caller's session is cleared by
 * `requireUser`; the client contributes the code, the answer and the PIN.
 */

import { z } from "zod";
import { auth } from "@/lib/auth";
import { requireUser } from "@/lib/session";
import { newDeviceRefusal } from "@/lib/device-grace";
import { rateLimit } from "@/lib/rate-limit-service";
import { getTranslations } from "@/lib/i18n/request";
import { getUserSecurity, verifyQuickPin } from "@polaris/auth";
import { decideDeviceRequest } from "@/lib/router/portal/device-request";

const answerSchema = z.object({
    code: z.string().trim().min(1).max(16),
    approve: z.boolean(),
    accept: z.boolean().default(false),
    pin: z.string().trim().max(32).default("")
});

export async function answerDeviceRequestAction(
    input: unknown
): Promise<{ error: string } | { outcome: "connected" | "granted" | "denied" }> {
    const user = await requireUser();
    const t = await getTranslations("account");
    const parsed = answerSchema.safeParse(input);
    if (!parsed.success || user.viewingAs) return { error: t("joinNetwork.errors.gone") };
    if (!(await rateLimit(`portal:device:answer:${user.id}`, 10, 10 * 60_000)).ok)
        return { error: t("joinNetwork.errors.tooMany") };
    if (parsed.data.approve) {
        const blocked = await newDeviceRefusal(user);
        if (blocked) return { error: blocked };
        if (!(await getUserSecurity(user.id)).hasPin) return { error: t("joinNetwork.errors.noPin") };
        if (!(await verifyQuickPin(auth, user.id, parsed.data.pin)))
            return { error: t("joinNetwork.errors.wrongPin") };
    }
    const result = await decideDeviceRequest(user.id, user.sessionId, parsed.data);
    return result.ok ? { outcome: result.outcome } : { error: t(`joinNetwork.errors.${result.reason}`) };
}
