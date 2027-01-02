/** The newest picture of the caller's own task, for the card in its chat. */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { lastLook } from "@/lib/polar/computer-last-look";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const threadId = z.string().uuid().safeParse(new URL(request.url).searchParams.get("threadId"));
    if (!threadId.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    return NextResponse.json({ image: lastLook(user.id, threadId.data) }, { headers: { "Cache-Control": "no-store" } });
}
