/**
 * One written reply outside a chat, on the model Automatic picks, paid and
 * counted the way Polar's chats are.
 *
 * Server-only.
 */

import { generateText } from "ai";
import { PLAIN_TURN } from "@/lib/polar/automatic";
import * as helpers from "@/lib/polar/helper-model";
import { automaticChoice } from "@/lib/polar/shared";
import type { PolarAccess } from "@/lib/polar/access";
import { resolvePolarModel } from "@/lib/polar/models";
import { classifyProviderFailure, failureLogLine } from "@/lib/polar/provider-failure";

export type WriteRefusal = "no_model" | "limit" | "failed";

export async function oneShot(
    userId: string,
    access: PolarAccess,
    input: {
        system: string;
        prompt: string;
        /** What was being done, for the log. */
        label: string;
        maxOutputTokens: number;
        timeoutMs: number;
    }
): Promise<{ text: string } | { refusal: WriteRefusal }> {
    const resolved = await resolvePolarModel(userId, automaticChoice("balanced"), PLAIN_TURN, access);
    if (typeof resolved === "string") return { refusal: "no_model" };
    const helper: helpers.PolarHelper = { resolved, source: "automatic" };
    if (!(await helpers.helperMaySpend(userId, helper))) return { refusal: "limit" };
    try {
        const { text, totalUsage } = await generateText({
            maxRetries: 0,
            model: resolved.model,
            system: input.system,
            prompt: input.prompt,
            maxOutputTokens: input.maxOutputTokens,
            abortSignal: AbortSignal.timeout(input.timeoutMs)
        });
        await helpers.recordHelperUsage(userId, null, helper, totalUsage);
        return { text };
    } catch (error) {
        console.warn(
            failureLogLine(
                input.label,
                resolved.option.providerName,
                classifyProviderFailure(error),
                error
            )
        );
        return { refusal: "failed" };
    }
}
