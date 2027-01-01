/**
 * The tabs and panes this person has open in Polar. PUT stores them whole, made
 * from a revision: an old one answers 409 with what is stored.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { parseLayout } from "@/lib/polar/workbench/layout";
import { writeWorkbench } from "@/lib/polar/workbench/store";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
    revision: z.number().int().min(0).max(2_147_483_646),
    layout: z.unknown()
});

/** Well past 200 tabs with long names; anything larger is not a layout. */
const MAX_BYTES = 512 * 1024;

export async function PUT(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    if (user.viewingAs) return NextResponse.json({ error: "view_as" }, { status: 403 });
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES)
        return NextResponse.json({ error: "too_large" }, { status: 413 });
    const text = await request.text();
    if (text.length > MAX_BYTES) return NextResponse.json({ error: "too_large" }, { status: 413 });
    let body: unknown = null;
    try {
        body = JSON.parse(text);
    } catch {
        // Not JSON: refused below with everything else that is not a layout.
    }
    const parsed = bodySchema.safeParse(body);
    const layout = parsed.success ? parseLayout(parsed.data.layout) : null;
    if (!parsed.success || !layout) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const result = await writeWorkbench(user.id, layout, parsed.data.revision);
    return result.saved
        ? NextResponse.json({ revision: result.revision })
        : NextResponse.json({ error: "stale", ...result.stored }, { status: 409 });
}
