// The Code environments a person may start a session in, for the composer's picker.
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { codeAnswer } from "@/lib/polar/code-route";
import { polarCodeEnvironments } from "@/lib/agents/environments/code";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    return codeAnswer(() => polarCodeEnvironments(user), "/api/polar/code/environments");
}
