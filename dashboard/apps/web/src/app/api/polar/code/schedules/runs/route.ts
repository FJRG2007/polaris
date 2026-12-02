// One scheduled task's history of firings.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { codeAnswer } from "@/lib/polar/code-route";
import * as lifecycle from "@/lib/polar/code-lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    return codeAnswer(() => lifecycle.codeScheduleRuns(user, Object.fromEntries(new URL(request.url).searchParams)), "/api/polar/code/schedules/runs");
}
