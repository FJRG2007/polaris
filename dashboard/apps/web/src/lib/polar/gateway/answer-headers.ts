/**
 * What an answer says about who gave it, on every wire: the model, the provider
 * and how many others refused first. Beside the routing trail
 * (`router/headers.ts`), which tells the same in one line per step.
 *
 * Pure: the API hostname's CORS list reads it on the edge runtime.
 */

/** Response headers of the gateway a script on another origin may read. */
export const GATEWAY_EXPOSED_HEADERS = [
    "x-polar-model",
    "x-polar-provider",
    "x-polar-fallbacks",
    "x-polar-cache",
    "x-polar-embedding-family",
    "x-polar-embedding-dimensions",
    "x-routed-via",
    "x-fallback-attempts",
    "x-fallback-trail"
] as const;

const printable = (text: string): string => text.replace(/[^\x20-\x7e]/g, "_").slice(0, 200);

export function answeredHeaders(
    via: { provider: string; model: string } | null,
    fallbacks: number
): Record<string, string> {
    return {
        ...(via
            ? { "x-polar-model": printable(via.model), "x-polar-provider": printable(via.provider) }
            : {}),
        "x-polar-fallbacks": String(fallbacks)
    };
}
