// Delete an archived session's conversation and files for good.
import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { wireAnswer } from "@/lib/polar/code-route";
import { purgeSession } from "@/lib/agents/session-purge";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z.object({ sessionId: z.string().uuid() }).strict();

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller("code");
    if (user instanceof NextResponse) return user;
    // i18n-ignore: a status body no screen shows
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    const parsed = body.safeParse(await request.json().catch(() => null));
    // i18n-ignore: a status body no screen shows
    if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    return wireAnswer({ ok: await purgeSession(user.id, parsed.data.sessionId) });
}
