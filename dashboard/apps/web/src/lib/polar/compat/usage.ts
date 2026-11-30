/** `GET /v1/usage`: the caller's gateway spend this month (`gateway/usage-report.ts`). */

import { rateLimit } from "@/lib/rate-limit-service";
import { compatCaller } from "@/lib/polar/compat/auth";
import { compatError, errorResponse, isCompatError } from "@/lib/polar/compat/errors";
import { gatewayUsageReport } from "@/lib/polar/gateway/usage-report";

/** Reports one account may ask for a minute: a dashboard polling it is fine,
 *  a loop is not. */
const READS_PER_MINUTE = 30;

export async function readUsage(request: Request): Promise<Response> {
    const caller = await compatCaller(request);
    if (isCompatError(caller)) return errorResponse(caller, "openai");
    const limited = await rateLimit(`polar-api-usage:${caller.userId}`, READS_PER_MINUTE, 60_000);
    if (!limited.ok) {
        return errorResponse(
            compatError("rate_limit_error", "Too many usage reads. Try again shortly.", Math.ceil(limited.retryAfterMs / 1000)),
            "openai"
        );
    }
    try {
        return Response.json(
            await gatewayUsageReport(caller.userId, {
                apiKeyId: caller.keyId,
                urlTokenId: caller.urlTokenId ?? null,
                profileId: caller.profile?.id ?? null
            }),
            { headers: { "cache-control": "no-store" } }
        );
    } catch (error) {
        console.error("polar api: usage report failed", error instanceof Error ? error.message : error);
        return errorResponse(compatError("api_error", "The usage report could not be read."), "openai");
    }
}
