/**
 * PUT /api/agents/sessions/upload?sessionId&path&replace - one file from the
 * reader's device into a session's checkout. The body is the file as it is, so
 * nothing of it is held in memory on the way.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { apiPermission } from "@/lib/api-session";
import { getSession } from "@/lib/agents/session-service";
import { uploadToSession } from "@/lib/agents/session-checkout";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query = z.object({
    sessionId: z.string().uuid(),
    path: z.string().min(1).max(1024),
    replace: z.enum(["0", "1"])
});

export async function PUT(request: Request): Promise<Response> {
    const user = await apiPermission("agents.manage");
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ ok: false, problem: "viewing" });
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    const announced = request.headers.get("content-length") ?? "";
    if (!parsed.success || !/^\d{1,15}$/.test(announced))
        return NextResponse.json({ ok: false, problem: "failed" }, { status: 400 });
    const session = await getSession(parsed.data.sessionId, user.id);
    if (!session) return NextResponse.json({ ok: false, problem: "missing" });
    const { path, replace } = parsed.data;
    return NextResponse.json(
        await uploadToSession(
            session,
            { path, replace: replace === "1" },
            request.body,
            Number(announced)
        )
    );
}
