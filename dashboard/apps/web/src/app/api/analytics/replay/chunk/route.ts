/**
 * One chunk of a recording, for the player: the gzip file as it was stored, streamed
 * from the storage it was written to rather than read whole. Reading takes the same
 * `view` access as reading the site's numbers, and a recording is only ever served
 * under the site it belongs to.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { userHasManage } from "@/lib/session";
import { openReplayChunk } from "@/lib/analytics-replay";
import { siteAccess } from "@/app/(app)/analytics/site-access";
import { requireAnalyticsReader } from "@/app/(app)/analytics/reader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
    scopeType: z.enum(["application", "polaris", "external"]),
    scopeId: z.string().max(64),
    id: z.string().uuid(),
    seq: z.coerce.number().int().min(0).max(10_000)
});

export async function GET(request: Request): Promise<Response> {
    const { user } = await requireAnalyticsReader();
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    // i18n-ignore: status bodies no screen shows
    if (!query.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
    const access = await siteAccess(user.id, await userHasManage(user, "system.manage"), query.data.scopeType, query.data.scopeId);
    // i18n-ignore: status bodies no screen shows
    if (!access) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const chunk = await openReplayChunk(access.site.id, query.data.id, query.data.seq);
    // i18n-ignore: status bodies no screen shows
    if (!chunk) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return new Response(chunk.stream, {
        headers: {
            "Content-Type": "application/gzip",
            "Content-Length": String(chunk.bytes),
            "Cache-Control": "private, max-age=3600, immutable"
        }
    });
}
