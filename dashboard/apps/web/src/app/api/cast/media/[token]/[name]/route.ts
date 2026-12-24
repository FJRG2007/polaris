/**
 * What a TV fetches when it is cast to. Reached from the LAN on plain HTTP as
 * `/cast/<token>/<name>` (`lib/cast/cast-edge`). No session: the token is the proof,
 * and `serveGrant` reads the source as the person who started the cast.
 */

import { serveGrant } from "@/lib/cast/cast-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ token: string }> }): Promise<Response> {
    const { token } = await context.params;
    const served = await serveGrant(token, request);
    // The address is a bearer secret: never cached, never forwarded as a referrer.
    const headers = new Headers(served.headers);
    headers.set("cache-control", "no-store");
    headers.set("referrer-policy", "no-referrer");
    if (request.method === "HEAD") {
        void served.body?.cancel().catch(() => undefined);
        return new Response(null, { status: served.status, headers });
    }
    return new Response(served.body, { status: served.status, headers });
}

export const HEAD = GET;
