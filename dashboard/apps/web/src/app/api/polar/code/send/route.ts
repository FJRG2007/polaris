// A message into one of the person's sessions, from another of theirs or from them.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { codeAnswer, jsonBody } from "@/lib/polar/code-route";
import * as lifecycle from "@/lib/polar/code-lifecycle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller("code");
    if (user instanceof NextResponse) return user;
    const body = await jsonBody(request);
    return codeAnswer(() => lifecycle.codeSend(user, body), "/api/polar/code/send");
}
