/**
 * The route a call took, as response headers on the compatible API and as the
 * line under a chat answer:
 *
 * - `X-Routed-Via: provider/model` - who answered.
 * - `X-Context-Window: N` - the tokens that model takes, when known, so an
 *   agent on this API summarizes in time whichever model answers it.
 * - `X-Fallback-Attempts: N` - how many steps were refused before it.
 * - `X-Fallback-Trail` - those steps, at most ten, as
 *   `provider/model key=<key>=<kind>` joined by `; `. A key is its name for
 *   the caller's own key, else the first eight characters of its id.
 * - `X-Fallback-Detail` - the same steps with how long each took, only when
 *   the deployment turns it on.
 *
 * Header values are kept to printable ASCII without the separators the trail
 * itself uses, so a key name can never break a header or forge an entry.
 *
 * Pure.
 */

import type { FailureKind } from "@/lib/polar/provider-failure";

/** One refused step, as the trail names it. */
export interface TrailStep {
    provider: string;
    model: string;
    kind: FailureKind;
    keyId?: string | null;
    keyName?: string | null;
    /** The caller's own key (its name may be shown) or one shared with them. */
    keySource?: "own" | "instance" | string | null;
    latencyMs?: number | null;
}

export const WINDOW_HEADER = "x-context-window";

/** Most hops the trail lists. */
export const TRAIL_MOST = 10;
/** Longest piece of text one hop shows. */
const PIECE_MOST = 80;

/** Text safe inside a header and inside the trail: printable ASCII, no `;`,
 *  `=` or spaces. Pure. */
export function headerSafe(text: string, most = PIECE_MOST): string {
    return text
        .normalize("NFKD")
        .replace(/[^\x21-\x7e]/g, "_")
        .replace(/[;=,]/g, "_")
        .slice(0, most);
}

/** How a step's key is named in the trail. Pure. */
export function trailKey(step: Pick<TrailStep, "keyId" | "keyName" | "keySource">): string {
    if (step.keySource === "own" && step.keyName) return headerSafe(step.keyName, 32);
    if (step.keyId) return headerSafe(step.keyId.slice(0, 8));
    return "none";
}

/** The trail header's value. Pure. */
export function fallbackTrail(steps: readonly TrailStep[]): string {
    return steps
        .slice(0, TRAIL_MOST)
        .map(
            (step) =>
                `${headerSafe(step.provider)}/${headerSafe(step.model)} key=${trailKey(step)}=${step.kind}`
        )
        .join("; ");
}

/** The detail header's value: each hop with its time. Pure. */
export function fallbackDetail(steps: readonly TrailStep[]): string {
    return steps
        .slice(0, TRAIL_MOST)
        .map(
            (step, index) =>
                `${index + 1}:${headerSafe(step.provider)}/${headerSafe(step.model)}:${step.kind}:${
                    step.latencyMs === null || step.latencyMs === undefined
                        ? "-"
                        : `${Math.round(step.latencyMs)}ms`
                }`
        )
        .join("; ");
}

/** Every routing header for a call answered by `via` after `refused`. Pure. */
export function routingHeaders(
    via: { provider: string; model: string; window?: number | null } | null,
    refused: readonly TrailStep[],
    detail = false
): Record<string, string> {
    const headers: Record<string, string> = {
        "x-fallback-attempts": String(refused.length)
    };
    if (via) headers["x-routed-via"] = `${headerSafe(via.provider)}/${headerSafe(via.model, 200)}`;
    if (via?.window) headers[WINDOW_HEADER] = String(via.window);
    if (refused.length > 0) {
        headers["x-fallback-trail"] = fallbackTrail(refused);
        if (detail) headers["x-fallback-detail"] = fallbackDetail(refused);
    }
    return headers;
}
