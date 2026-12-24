/**
 * The ceiling for a route anybody may call.
 *
 * A route with no session still costs something per call - an upstream lookup, a
 * download, a database read - and nothing else stands between a loop and that
 * cost. This counts per address and answers 429 with the time to wait; a route
 * calls it first and returns what it gives back when it is not null.
 */

import { clientIp } from "@/lib/request-context";
import { rateLimit } from "@/lib/rate-limit-service";

/** A 429 when this address has used up `limit` calls in `windowMs`, else null. */
export async function publicLimit(
    bucket: string,
    limit: number,
    windowMs: number = 60_000
): Promise<Response | null> {
    const result = await rateLimit(`${bucket}:${(await clientIp()) ?? "unknown"}`, limit, windowMs);
    if (result.ok) return null;
    return new Response(null, {
        status: 429,
        headers: {
            "retry-after": String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))),
            "cache-control": "no-store"
        }
    });
}
