/**
 * POST /api/flags/ofrep/v1/evaluate/flags/:key - one feature flag, for whoever the
 * app's context describes. OpenFeature's Remote Evaluation Protocol.
 */

import { evaluateOne } from "@/lib/deploy/app-flag-serve";
import { FLAG_CORS, readFlagRequest, refused } from "@/lib/deploy/app-flag-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export { flagOptions as OPTIONS } from "@/lib/deploy/app-flag-http";

export async function POST(
    request: Request,
    { params }: { params: Promise<{ key: string }> }
): Promise<Response> {
    const { key } = await params;
    const asked = await readFlagRequest(request, { key });
    if (asked instanceof Response) return asked;
    const answer = evaluateOne(asked.reader, key, asked.context);
    if ("errorCode" in answer)
        return refused(answer.errorCode === "FLAG_NOT_FOUND" ? 404 : 400, answer);
    return Response.json(answer, { headers: FLAG_CORS });
}
