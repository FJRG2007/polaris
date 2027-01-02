/**
 * What the gateway adds to every compatible-API call, whatever wire asked:
 * the client profile's rules, a per-credential rate limit, and the profile's
 * monthly ceilings. Kept out of `compat/run.ts` so each piece is one function
 * a test can call.
 *
 * Server-only.
 */

import type { ModelMessage } from "ai";
import { rateLimit } from "@/lib/rate-limit-service";
import { warnNearLimit } from "@/lib/polar/gateway/app-warnings";
import { appAdmission } from "@/lib/polar/gateway/app-admission";
import { UNRESTRICTED, allowsFeature, type Feature } from "@/lib/polar/company/rules";
import type { CompatCaller } from "@/lib/polar/compat/auth";
import { compatError, type CompatError } from "@/lib/polar/compat/errors";
import type { GatewayUsageClient } from "@/lib/polar/usage";
import { capReached, isCapped, profileSpend, type GatewayProfile } from "@/lib/polar/gateway/profiles";

/** Calls one key or URL token may make a minute, beside the per-account limit
 *  `prepareCall` holds: a key handed to one client cannot spend the account's
 *  whole allowance by itself. */
export const CALLS_PER_KEY_MINUTE = 1_200;
/** Calls one account may make a minute, on every wire together. It stops a
 *  runaway loop and nothing less: an app with many users of its own calls
 *  through one account, and a lower ceiling is set per app. */
export const CALLS_PER_USER_MINUTE = 3_000;

/** The model a call runs on: the profile's, when it pins one. Pure. */
export function profileModel(caller: Pick<CompatCaller, "profile">, asked: string): string {
    return caller.profile?.model?.trim() || asked;
}

/**
 * The messages with the profile's prompt first. The client's own system text
 * stays, after it: a client cannot remove the prompt or take its place, only
 * add to it. Pure.
 */
export function withProfilePrompt(
    profile: Pick<GatewayProfile, "systemPrompt"> | null | undefined,
    messages: readonly ModelMessage[]
): ModelMessage[] {
    const prompt = profile?.systemPrompt.trim();
    if (!prompt) return [...messages];
    return [{ role: "system", content: prompt }, ...messages];
}

/** The credential a usage row names. Pure. */
export function usageClient(
    caller: Pick<CompatCaller, "keyId" | "urlTokenId" | "profile" | "runId" | "tags">
): GatewayUsageClient {
    return {
        apiKeyId: caller.keyId ?? null,
        urlTokenId: caller.urlTokenId ?? null,
        // A repository run's profile is made up on the spot (`run:<id>`), and the
        // column takes a stored profile's id: naming it lost the whole row.
        profileId: caller.runId ? null : (caller.profile?.id ?? null),
        ...(caller.tags?.length ? { tags: caller.tags } : {})
    };
}

/** The rate-limit bucket of the credential calling, or null for a native
 *  session's token (held to its account's limit only). Pure. */
export function credentialBucket(caller: Pick<CompatCaller, "keyId" | "urlTokenId">): string | null {
    if (caller.urlTokenId) return `polar-api-token:${caller.urlTokenId}`;
    if (caller.keyId) return `polar-api-key:${caller.keyId}`;
    return null;
}

function limited(retryAfterMs: number, message: string): CompatError {
    return compatError("rate_limit_error", message, Math.max(1, Math.ceil(retryAfterMs / 1000)));
}

const CAP_REACHED = {
    tokens: "This key has used its monthly token allowance. It resets at the start of next month.",
    requests: "This key has made its monthly number of requests. It resets at the start of next month.",
    money: "This key has reached its monthly spending limit. It resets at the start of next month."
} as const;

/** The credential's own rate limit and the profile's ceilings, or why the
 *  call may not run. */
export async function gatewayAdmission(
    caller: CompatCaller,
    { perUser = false, feature }: { perUser?: boolean; feature?: Feature } = {}
): Promise<CompatError | null> {
    // The company's switches hold on every wire, not only the chat ones.
    if (feature && !allowsFeature(caller.access.company ?? UNRESTRICTED, feature))
        return compatError("permission_error", "Your organization has turned this off for this account.");
    if (perUser) {
        const user = await rateLimit(`polar-api:${caller.userId}`, CALLS_PER_USER_MINUTE, 60_000);
        if (!user.ok) return limited(user.retryAfterMs, "Too many requests to Polar from this account. Try again shortly.");
    }
    const bucket = credentialBucket(caller);
    if (bucket) {
        const key = await rateLimit(bucket, CALLS_PER_KEY_MINUTE, 60_000);
        if (!key.ok) return limited(key.retryAfterMs, "Too many requests with this key. Try again shortly.");
    }
    const profile = caller.profile;
    if (profile?.app) {
        const over = await appAdmission(profile.id, profile.app, new Date(), {
            userId: caller.userId,
            name: profile.name
        });
        if (over) return over;
    }
    if (profile && isCapped(profile)) {
        let reached: ReturnType<typeof capReached>;
        try {
            const spend = await profileSpend(profile.id);
            reached = capReached(profile, spend);
            warnNearLimit({ userId: caller.userId, id: profile.id, name: profile.name }, "month", [
                [spend.requests, profile.monthlyRequests],
                [spend.tokens, profile.monthlyTokens],
                [spend.usd, profile.monthlyUsd]
            ]);
        } catch (error) {
            // A ceiling that cannot be read is not a reason to spend past it.
            console.error("polar gateway: profile spend unreadable", error instanceof Error ? error.message : error);
            return compatError("api_error", "Polar could not check this key's monthly limit. Try again.");
        }
        if (reached) {
            return compatError(
                "rate_limit_error",
                CAP_REACHED[reached]
            );
        }
    }
    return null;
}
