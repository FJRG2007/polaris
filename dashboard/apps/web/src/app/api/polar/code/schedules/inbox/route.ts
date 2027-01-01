// The inbox of scheduled runs: a page of them, and marking them read or put away.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import * as lifecycle from "@/lib/polar/code-lifecycle";
import { codeAnswer, jsonBody } from "@/lib/polar/code-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PATH = "/api/polar/code/schedules/inbox";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const query = Object.fromEntries(new URL(request.url).searchParams);
    return codeAnswer(() => lifecycle.codeScheduleInbox(user, query), PATH);
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    // Looking as somebody else reads their inbox and changes nothing in it.
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const body = await jsonBody(request);
    return codeAnswer(() => lifecycle.codeScheduleInboxChange(user, body), PATH);
}
