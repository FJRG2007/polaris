// Keep a spare session machine ready while Code is open. See lib/agents/session-spares.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { polarCodeWarm } from "@/lib/polar/code";
import { jsonBody } from "@/lib/polar/code-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    return NextResponse.json(await polarCodeWarm(user, await jsonBody(request)));
}
