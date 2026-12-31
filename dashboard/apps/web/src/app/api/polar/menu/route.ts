/**
 * GET /api/polar/menu?group=&q= - one group of the composer's "/" or "@" menu,
 * for the signed-in person. A group at a time, so the quick ones show while a
 * slow one (Drive, a connector's server) is still being read.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { polarCaller } from "@/lib/polar/access";
import { menuRows } from "@/lib/polar/menu/search";
import { MENU_GROUPS } from "@/lib/polar/menu/rows";
import { rateLimit } from "@/lib/rate-limit-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
    group: z.enum(MENU_GROUPS),
    q: z.string().trim().max(100).default(""),
    offset: z.coerce.number().int().min(0).max(200).default(0),
    sessionId: z.string().uuid().nullable().default(null),
    repository: z.string().max(300).nullable().default(null),
    branch: z.string().max(250).default(""),
    server: z.string().uuid().nullable().default(null)
});

export async function GET(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const limited = await rateLimit(`polar-menu:${user.id}`, 600, 60_000);
    if (!limited.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
    try {
        return NextResponse.json(await menuRows(user, query.data));
    } catch (error) {
        console.error(`polar: the menu's ${query.data.group} could not be read`, error);
        return NextResponse.json({ error: "failed" }, { status: 500 });
    }
}
