// The conversations a CLI kept on a Code session's machine: listed, read and carried on.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import * as history from "@/lib/polar/code-cli-history";
import { codeAnswer, jsonBody } from "@/lib/polar/code-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const query = Object.fromEntries(new URL(request.url).searchParams);
    return codeAnswer(() => history.cliHistoryRead(user, query), "/api/polar/code/cli-history");
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const body = await jsonBody(request);
    return codeAnswer(() => history.cliHistoryContinue(user, body), "/api/polar/code/cli-history");
}
