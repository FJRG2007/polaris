/**
 * The router's entry for one machine, for a screen elsewhere that knows its
 * hardware or IP address. An administrator's alone, like the rest of the Router
 * app: anybody else is told of nothing, so their screen simply has no line.
 */

import { NextResponse } from "next/server";
import { backgroundUser } from "@/lib/session";
import { findOnNetwork, whereaboutsSchema } from "@/lib/router/equipment/clients/whereabouts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const headers = { "cache-control": "no-store" };
    const user = await backgroundUser();
    const query = whereaboutsSchema.safeParse(
        Object.fromEntries(new URL(request.url).searchParams)
    );
    if (!user?.isAdmin) return NextResponse.json({ client: null }, { status: 403, headers });
    if (!query.success) return NextResponse.json({ client: null }, { status: 400, headers });
    try {
        return NextResponse.json({ client: await findOnNetwork(query.data) }, { headers });
    } catch (error) {
        console.error("polaris: a machine could not be looked for on the network:", error);
        return NextResponse.json({ client: null }, { headers });
    }
}
