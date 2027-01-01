/**
 * POST /api/flags/ofrep/v1/evaluate/flags - every feature flag an app may read,
 * for whoever its context describes. The address and the answer are OpenFeature's
 * Remote Evaluation Protocol. An unchanged answer is a 304.
 */

import { evaluateAll } from "@/lib/deploy/app-flag-serve";
import { FLAG_CORS, readFlagRequest } from "@/lib/deploy/app-flag-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export { flagOptions as OPTIONS } from "@/lib/deploy/app-flag-http";

export async function POST(request: Request): Promise<Response> {
    const asked = await readFlagRequest(request);
    if (asked instanceof Response) return asked;
    const { flags, etag } = evaluateAll(asked.reader, asked.context);
    const headers = { ...FLAG_CORS, etag };
    // A proxy on the way that compresses marks the tag weak.
    if (request.headers.get("if-none-match")?.replace(/^W\//, "") === etag)
        return new Response(null, { status: 304, headers });
    return Response.json({ flags }, { headers });
}
