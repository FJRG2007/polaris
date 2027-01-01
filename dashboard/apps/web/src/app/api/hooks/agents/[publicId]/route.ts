/**
 * POST /api/hooks/agents/<id> - wake an always-on agent from another system
 * (`lib/polar/always-on/triggers.ts`). No sign-in: the unguessable id and the
 * signature are the proof.
 */

import { receiveAgentWebhook } from "@/lib/polar/always-on/triggers";
import {
    DELIVERY_HEADER,
    SIGNATURE_HEADER,
    TIMESTAMP_HEADER,
    readCappedBody
} from "@/lib/agents/session-webhook-sign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
    request: Request,
    segment: { params: Promise<{ publicId: string }> }
): Promise<Response> {
    const { publicId } = await segment.params;
    const body = await readCappedBody(request).catch(() => null);
    try {
        const status = await receiveAgentWebhook({
            publicId,
            body,
            timestamp: request.headers.get(TIMESTAMP_HEADER),
            deliveryId: request.headers.get(DELIVERY_HEADER),
            signature: request.headers.get(SIGNATURE_HEADER)
        });
        return new Response(null, { status, headers: { "cache-control": "no-store" } });
    } catch (error) {
        console.error("polaris: an agent webhook delivery failed:", error);
        return new Response(null, { status: 500 });
    }
}
