// What the caller's running Code sessions are doing, asked again while the
// workbench is in view.
import { z } from "zod";
import { NextResponse } from "next/server";
import { listParam } from "@/lib/poll-route";
import { polarCaller } from "@/lib/polar/access";
import { codeAnswer } from "@/lib/polar/code-route";
import { polarCodeActivity } from "@/lib/polar/code-activity";
import { ACTIVITY_MOST } from "@/lib/polar/code-activity-shape";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query = z.object({
    ids: listParam.pipe(z.array(z.string().uuid()).min(1).max(ACTIVITY_MOST))
});

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    // i18n-ignore: a status body no screen shows
    if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
    return codeAnswer(() => polarCodeActivity(user, parsed.data.ids), "/api/polar/code/activity");
}
