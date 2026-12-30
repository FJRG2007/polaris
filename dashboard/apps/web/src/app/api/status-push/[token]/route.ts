/**
 * The address a push monitor's service calls: `GET` or `POST
 * /api/status-push/<token>`, with `?status=down` to report a failure. The token
 * is the credential, so there is no session; an unknown one answers 404.
 */

import { clientIp } from "@/lib/request-context";
import { recordBeat } from "@/lib/monitors/history";
import { rateLimit } from "@/lib/rate-limit-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Many jobs may report from one address; this is generous for them and no more. */
const PER_MINUTE = 600;

async function beat(request: Request, context: { params: Promise<unknown> }): Promise<Response> {
    const ip = (await clientIp()) ?? "unknown";
    const limit = await rateLimit(`status.push:${ip}`, PER_MINUTE, 60_000);
    if (!limit.ok) return new Response(null, { status: 429, headers: { "retry-after": "60" } });
    const { token } = (await context.params) as { token?: string };
    const down = new URL(request.url).searchParams.get("status") === "down";
    const known = typeof token === "string" && (await recordBeat(token, down));
    return Response.json(
        { ok: known },
        { status: known ? 200 : 404, headers: { "cache-control": "no-store" } }
    );
}

export const GET = beat;
export const POST = beat;
