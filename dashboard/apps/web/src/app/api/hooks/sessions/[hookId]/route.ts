/**
 * POST /api/hooks/sessions/{hookId} - a signed delivery into a session
 * (`lib/agents/session-webhooks.ts`). No sign-in: the hook's unguessable id
 * names it and its HMAC signature proves the sender holds its secret.
 *
 * Answers carry no detail a stranger could learn from: an unknown, revoked or
 * malformed id is the same 404, and a refused signature says only which of
 * malformed, stale or wrong it was, so an honest sender can fix its clock.
 */

import { receiveSessionWebhook } from "@/lib/agents/session-webhooks";
import {
    DELIVERY_HEADER,
    SIGNATURE_HEADER,
    TIMESTAMP_HEADER,
    readCappedBody
} from "@/lib/agents/session-webhook-sign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function POST(request: Request, segment: { params: Promise<{ hookId: string }> }): Promise<Response> {
    const { hookId } = await segment.params;
    const body = await readCappedBody(request).catch(() => null);
    try {
        const outcome = await receiveSessionWebhook({
            publicId: hookId,
            body,
            timestamp: request.headers.get(TIMESTAMP_HEADER),
            deliveryId: request.headers.get(DELIVERY_HEADER),
            signature: request.headers.get(SIGNATURE_HEADER)
        });
        switch (outcome.status) {
            case 202:
            case 200:
                return Response.json({ delivery: outcome.delivery }, { status: outcome.status, headers: NO_STORE });
            case 401:
                return Response.json({ error: outcome.reason }, { status: 401, headers: NO_STORE });
            case 409:
                return Response.json({ error: outcome.reason }, { status: 409, headers: NO_STORE });
            case 413:
                // i18n-ignore: an API status body read by programs
                return Response.json({ error: "too_large" }, { status: 413, headers: NO_STORE });
            case 429:
                return Response.json(
                    // i18n-ignore: as above
                    { error: "rate_limited" },
                    { status: 429, headers: { ...NO_STORE, "retry-after": String(outcome.retryAfter) } }
                );
            default:
                // i18n-ignore: as above
                return Response.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
        }
    } catch (error) {
        console.error("polaris: a session webhook delivery failed:", error);
        // i18n-ignore: as above
        return Response.json({ error: "failed" }, { status: 500, headers: NO_STORE });
    }
}
