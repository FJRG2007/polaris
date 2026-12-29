/**
 * The address a push monitor's service calls: `GET` or `POST
 * /api/status-push/<token>`, with `?status=down` to report a failure. The token
 * is the credential, so there is no session; an unknown one answers 404.
 */

import { recordBeat } from "../../../../lib/monitors";

async function beat(
    request: Request,
    context: { params: Promise<unknown> }
): Promise<Response> {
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
