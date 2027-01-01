// A page of the Code sessions the caller reaches, the waiting ones first.
import { NextResponse } from "next/server";
import * as live from "@/lib/polar/live/read";
import { polarCaller } from "@/lib/polar/access";
import { codeAnswer } from "@/lib/polar/code-route";
import * as shape from "@/lib/polar/live/shape";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const query = Object.fromEntries(new URL(request.url).searchParams);
    const parsed = shape.liveQuerySchema.safeParse(query);
    // i18n-ignore: a status body no screen shows
    if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
    return codeAnswer(() => live.livePage(user, parsed.data), "/api/polar/live");
}
