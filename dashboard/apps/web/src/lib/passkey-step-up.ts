/**
 * A passkey as the fresh second step, on the web side: which address the
 * request is on, which session is asking, and the sentence each refusal reads
 * as. The challenge and the check are `@polaris/auth`'s (`passkey-step-up`).
 *
 * The session is resolved here rather than taken from the caller, so the
 * challenge is always bound to the real session in hand - an administrator
 * viewing another account is still themselves here, and proves nothing for the
 * account on screen.
 *
 * Reusable by any gate that asks for a fresh second factor: `proveStepUp` uses
 * it for the "passkey" proof, and so can any other flow that needs one.
 */

import { headers } from "next/headers";
import { passkeyCeremony } from "@/lib/auth";
import { resolveSession } from "@/lib/session";
import { readerWords } from "@/lib/i18n/reader-words";
import { rateLimit } from "@/lib/rate-limit-service";
import type { PasskeyAssertion } from "@polaris/core";
import {
    issuePasskeyStepUp,
    passkeysUsableHere,
    verifyPasskeyStepUp,
    type PasskeyRequestOptions,
    type PasskeyStepUpOutcome
} from "@polaris/auth";

/** Challenges one account may ask for in a window: a prompt per confirmation,
 *  with room for the canceled ones, and a bound on the rows it can leave. */
const CHALLENGE_LIMIT = 20;
const CHALLENGE_WINDOW_MS = 15 * 60 * 1000;

async function ceremonyHere() {
    return passkeyCeremony(await headers());
}

/** The real session, when it belongs to `userId`. */
async function sessionOf(userId: string): Promise<{ userId: string; sessionId: string } | null> {
    const session = await resolveSession();
    return session && session.id === userId ? { userId, sessionId: session.sessionId } : null;
}

/** Whether this account has an enabled passkey that works on the address this
 *  request arrived on - whether "passkey" is a way it can confirm here. */
export async function passkeyStepUpAvailable(userId: string): Promise<boolean> {
    const ceremony = await ceremonyHere();
    if (!ceremony) return false;
    return (await passkeysUsableHere(userId, ceremony.rpIDs ?? ceremony.rpID)) > 0;
}

/**
 * A challenge for this session and purpose. `only` narrows it to one of the
 * account's passkeys, enabled or not - for turning that passkey on or off with
 * itself. The caller decides that the purpose is one `only` may be used for.
 */
export async function passkeyStepUpChallenge(
    userId: string,
    purpose: string,
    only?: { passkeyId: string }
): Promise<{ options: PasskeyRequestOptions } | { error: string }> {
    const t = await readerWords("accountSecurity");
    const [ceremony, scope] = await Promise.all([ceremonyHere(), sessionOf(userId)]);
    if (!scope) return { error: t("known.notAWayToConfirm") };
    if (!ceremony) return { error: t("known.passkeyNoneHere") };
    const throttle = await rateLimit(
        `passkey-step-up:${userId}`,
        CHALLENGE_LIMIT,
        CHALLENGE_WINDOW_MS
    );
    if (!throttle.ok) {
        return {
            error: t("errors.tooManyAttempts", {
                minutes: Math.max(1, Math.ceil(throttle.retryAfterMs / 60000))
            })
        };
    }
    const options = await issuePasskeyStepUp({ ...scope, purpose }, ceremony, only);
    return options ? { options } : { error: t("known.passkeyNoneHere") };
}

/** Check the assertion made for this session's challenge for `purpose`. */
export async function provePasskeyStepUp(
    userId: string,
    purpose: string,
    response: PasskeyAssertion
): Promise<{ error?: string; passkeyId?: string }> {
    const t = await readerWords("accountSecurity");
    const [ceremony, scope] = await Promise.all([ceremonyHere(), sessionOf(userId)]);
    if (!scope) return { error: t("known.notAWayToConfirm") };
    if (!ceremony) return { error: t("known.passkeyNoneHere") };
    const outcome = await verifyPasskeyStepUp({ ...scope, purpose }, ceremony, response);
    return outcome.ok ? { passkeyId: outcome.passkeyId } : { error: refusal(t, outcome.reason) };
}

type Refused = Extract<PasskeyStepUpOutcome, { ok: false }>["reason"];

function refusal(
    t: Awaited<ReturnType<typeof readerWords<"accountSecurity">>>,
    reason: Refused
): string {
    switch (reason) {
        case "no-challenge":
        case "expired":
            return t("known.passkeyStartAgain");
        case "unknown":
            return t("known.passkeyNotAsked");
        case "disabled":
            return t("known.passkeyTurnedOff");
        case "elsewhere":
            return t("known.passkeyNoneHere");
        case "failed":
            return t("known.passkeyNotVerified");
    }
}
