// The sessions one of the person's sessions started or forked, and interrupting, stopping or archiving one.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { codeAnswer, jsonBody } from "@/lib/polar/code-route";
import * as lifecycle from "@/lib/polar/code-lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    return codeAnswer(() => lifecycle.codeChildren(user, Object.fromEntries(new URL(request.url).searchParams)), "/api/polar/code/children");
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const body = await jsonBody(request);
    return codeAnswer(() => lifecycle.codeChildAction(user, body), "/api/polar/code/children");
}
