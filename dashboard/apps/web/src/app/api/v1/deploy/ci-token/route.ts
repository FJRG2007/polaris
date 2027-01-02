/**
 * POST /api/v1/deploy/ci-token - a pipeline's signed identity, for a key that
 * deploys one project for half an hour. There is no key yet, so callers are
 * counted by address.
 */

import { ZodError } from "zod";
import { clientIp } from "@/lib/request-context";
import { rateLimit } from "@/lib/rate-limit-service";
import { publicFailure } from "@/lib/deploy/api/refusal";
import { readBody, respond } from "@/lib/deploy/api/http";
import { ciTokenSchema } from "@/lib/deploy/api/schemas";
import { exchangeCiIdentity } from "@/lib/deploy/ci/exchange";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One address can be a whole company's runners. */
const PER_MINUTE = 60;

export async function POST(request: Request): Promise<Response> {
    const turn = await rateLimit(`deploy-ci-token:${(await clientIp()) ?? "unknown"}`, PER_MINUTE, 60_000);
    if (!turn.ok) {
        const seconds = Math.max(1, Math.ceil(turn.retryAfterMs / 1000));
        return Response.json(
            { error: `Too many requests. Try again in ${seconds}s.` },
            { status: 429, headers: { "Retry-After": String(seconds) } }
        );
    }
    try {
        const { token } = ciTokenSchema.parse(await readBody(request));
        return respond(new URL(request.url), await exchangeCiIdentity(token), undefined, 201);
    } catch (caught) {
        const failure =
            caught instanceof ZodError
                ? { status: 400, message: "Send the identity as { \"token\": \"...\" }." }
                : publicFailure(caught, "exchange the identity");
        return Response.json({ error: failure.message }, { status: failure.status });
    }
}
