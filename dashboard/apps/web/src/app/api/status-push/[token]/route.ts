/**
 * The address a push monitor's service calls: `GET` or `POST
 * /api/status-push/<token>`. `?status=start` says a run began, `?status=down`
 * (or `fail`) that it failed, and anything else that it succeeded. The token is
 * the credential, so there is no session; an unknown one answers 404.
 */

import { clientIp } from "@/lib/request-context";
import { recordPing, type PingSignal } from "@/lib/monitors/checkin-runs";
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
    const status = new URL(request.url).searchParams.get("status");
    const signal: PingSignal =
        status === "start" ? "start" : status === "down" || status === "fail" ? "fail" : "ok";
    const known = typeof token === "string" && (await recordPing(token, signal));
    return Response.json(
        { ok: known },
        { status: known ? 200 : 404, headers: { "cache-control": "no-store" } }
    );
}

export const GET = beat;
export const POST = beat;
