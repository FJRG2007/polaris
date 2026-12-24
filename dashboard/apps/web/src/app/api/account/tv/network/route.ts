/**
 * GET /api/account/tv/network - the TVs this server knows that the signed-in
 * account may see in Places, with the network each is on. The install dialog
 * adds them to the desktop app's search, which only covers its own network.
 */

import { z } from "zod";
import { apiUser } from "@/lib/api-session";
import { networkTvsFor } from "@/lib/tv/network-tvs-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query = z.object({}).strict();

export async function GET(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    if (!query.safeParse(Object.fromEntries(new URL(request.url).searchParams)).success) {
        return new Response(null, { status: 400 });
    }
    return Response.json(await networkTvsFor(user), { headers: { "Cache-Control": "no-store" } });
}
