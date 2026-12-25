/**
 * GET /api/tv/show/media - the file on the TV, read as the person who sent it,
 * for as long as that show runs. The cookie is the proof; the address names nothing.
 */

import { showMediaResponse, viewedShow } from "@/lib/tv/show/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const show = await viewedShow(request);
    if (!show) return new Response("Not found", { status: 404 });
    const served = await showMediaResponse(show, request);
    const headers = new Headers(served.headers);
    headers.set("cache-control", "no-store");
    headers.set("referrer-policy", "no-referrer");
    return new Response(served.body, { status: served.status, headers });
}
