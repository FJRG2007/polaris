// A running session's environment: read for its details, and changed there
// (the change reaches it the next time it starts).
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { codeAnswer, jsonBody } from "@/lib/polar/code-route";
import { polarCodeSessionEnvironment, polarCodeSetSessionEnvironment } from "@/lib/agents/environments/code";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const id = new URL(request.url).searchParams.get("sessionId");
    return codeAnswer(() => polarCodeSessionEnvironment(user, id), "/api/polar/code/environment");
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const body = await jsonBody(request);
    return codeAnswer(() => polarCodeSetSessionEnvironment(user, body), "/api/polar/code/environment");
}
