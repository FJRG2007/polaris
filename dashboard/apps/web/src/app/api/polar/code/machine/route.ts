// A Code session's machine: read for its panel, and paused, resumed or resized.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { codeAnswer, jsonBody } from "@/lib/polar/code-route";
import * as machine from "@/lib/polar/code-machine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const query = Object.fromEntries(new URL(request.url).searchParams);
    return codeAnswer(() => machine.codeMachineRead(user, query), "/api/polar/code/machine");
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const body = await jsonBody(request);
    return codeAnswer(() => machine.codeMachineAction(user, body), "/api/polar/code/machine");
}
