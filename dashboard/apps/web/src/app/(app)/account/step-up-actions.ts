"use server";

/**
 * What the confirmation dialog needs before somebody can prove themselves: the
 * ways this account is able to, and a code sent down whichever of them they
 * picked.
 *
 * Deliberately separate from the action being confirmed. Every destructive act
 * asks the same two questions and the dialog that asks them is one component, so
 * a screen that adds a confirmation gets the same behavior rather than its own
 * near-copy of it - and the proof itself never travels through here. It goes
 * straight to the action it belongs to, which is the only place that knows what
 * it authorizes.
 */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { localized } from "./security/action-messages";
import {
    anyStepUpProofSchema,
    proveStepUp,
    sendStepUpCode,
    stepUpOptions,
    type StepUpChoice
} from "@/lib/step-up";
import { canNameSuccessor, NAME_SUCCESSOR_PURPOSE } from "@/lib/successor-service";
import { grantStepUp, stepUpRemainingMs, STEP_UP_PURPOSES } from "@/lib/step-up-grant";
import { passkeyStepUpChallenge } from "@/lib/passkey-step-up";
import type { PasskeyRequestOptions } from "@polaris/auth";
import { TWO_FACTOR_DELIVERY_METHODS, type TwoFactorDeliveryMethod } from "@polaris/core";

/**
 * What a code may be minted against.
 *
 * Kept to a shape rather than a list because the act names itself - `org-delete:
 * <id>` - and a registry of every purpose would be a second place to update
 * every time something becomes destructive. It only namespaces a code that is
 * already keyed to the account asking, so the worst a made-up purpose does is
 * mint a code that unlocks nothing.
 */
const purposeField = z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9][a-z0-9:.\-]*$/, "Unknown confirmation");

const methodField = z.enum(TWO_FACTOR_DELIVERY_METHODS);

export async function stepUpOptionsAction(): Promise<{ choices: StepUpChoice[] }> {
    const user = await requireUser();
    const { choices } = await stepUpOptions(user.id);
    return { choices };
}

export async function sendStepUpCodeAction(
    purpose: unknown,
    method: unknown
): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsedPurpose = purposeField.safeParse(purpose);
    const parsedMethod = methodField.safeParse(method);
    if (!parsedPurpose.success || !parsedMethod.success) {
        return { error: (await getTranslations("accountSecurity"))("errors.codeNotSent") };
    }
    // A code to name a successor is only sent for somebody else: the add it
    // unlocks would be refused, so nothing goes out for it.
    const purposeValue = parsedPurpose.data;
    if (purposeValue.startsWith(NAME_SUCCESSOR_PURPOSE)) {
        const candidate = purposeValue.slice(NAME_SUCCESSOR_PURPOSE.length);
        if (!(await canNameSuccessor(user.id, candidate))) {
            return { error: (await getTranslations("accountSecurity"))("errors.codeNotSent") };
        }
    }
    return localized(
        await sendStepUpCode(
            user.id,
            parsedPurpose.data,
            parsedMethod.data as TwoFactorDeliveryMethod
        )
    );
}

/**
 * A passkey challenge for one confirmation, bound to this session and to
 * `purpose`, answered once and within two minutes. Only issued when a passkey
 * is one of the ways this account can confirm here, so issuing it is the offer
 * `proveStepUp` relies on.
 */
export async function passkeyStepUpChallengeAction(
    purpose: unknown
): Promise<{ options?: PasskeyRequestOptions; error?: string }> {
    const user = await requireUser();
    const parsed = purposeField.safeParse(purpose);
    if (!parsed.success)
        return { error: (await getTranslations("accountSecurity"))("errors.unreadable") };
    const { choices } = await stepUpOptions(user.id);
    if (!choices.some((choice) => choice.proof === "passkey")) {
        return { error: (await getTranslations("accountSecurity"))("known.passkeyNoneHere") };
    }
    return passkeyStepUpChallenge(user.id, parsed.data);
}

/**
 * Answer the challenge for a screen that keeps its answer for a moment.
 *
 * The purpose is a closed list here, unlike the one above, and the difference is
 * the point: a made-up purpose can at worst mint a code that unlocks nothing,
 * while a made-up *grant* would be a proof about nothing that some screen might
 * one day accept. There is deliberately no purpose that covers everything.
 *
 * The proof itself is checked by `proveStepUp`, which refuses anything the
 * account has not actually armed - so an account with a second factor cannot
 * offer its password instead and quietly turn the gate into the thing it was put
 * there to strengthen.
 */
export async function proveStepUpAction(
    purpose: unknown,
    proof: unknown
): Promise<{ error?: string }> {
    const user = await requireUser();
    const scope = z.enum(STEP_UP_PURPOSES).safeParse(purpose);
    const parsed = anyStepUpProofSchema.safeParse(proof);
    if (!scope.success || !parsed.success)
        return { error: (await getTranslations("accountSecurity"))("errors.unreadable") };

    const result = await proveStepUp(user.id, scope.data, parsed.data);
    if (result.error) return localized(result);
    await grantStepUp(user.id, user.sessionId, scope.data);
    return {};
}

/** How long this session's last proof for one purpose has left, so a screen
 *  knows whether to ask at all. Zero when there is nothing to count. */
export async function stepUpRemainingAction(purpose: unknown): Promise<{ remainingMs: number }> {
    const user = await requireUser();
    const scope = z.enum(STEP_UP_PURPOSES).safeParse(purpose);
    if (!scope.success) return { remainingMs: 0 };
    return { remainingMs: await stepUpRemainingMs(user.id, user.sessionId, scope.data) };
}
