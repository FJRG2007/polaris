/**
 * One visitor's whole record as JSON: who they are, what is known about them, and
 * every visit and event kept for them. Reading it takes the same `view` access as
 * the profile it is downloaded from.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { userHasManage } from "@/lib/session";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { exportVisitor } from "@/lib/analytics-visitor-reads";
import { siteAccess } from "@/app/(app)/analytics/site-access";
import { requireAnalyticsReader } from "@/app/(app)/analytics/reader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({
    scopeType: z.enum(["application", "polaris", "external"]),
    scopeId: z.string().max(64)
});

export async function GET(
    request: Request,
    context: { params: Promise<{ visitorId: string }> }
): Promise<Response> {
    const { user } = await requireAnalyticsReader();
    const { visitorId } = await context.params;
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    const id = z.string().uuid().safeParse(visitorId);
    // i18n-ignore: status bodies no screen shows
    if (!query.success || !id.success)
        return NextResponse.json({ error: "Bad request" }, { status: 400 });
    const access = await siteAccess(
        user.id,
        await userHasManage(user, "system.manage"),
        query.data.scopeType,
        query.data.scopeId
    );
    // i18n-ignore: status bodies no screen shows
    if (!access) return NextResponse.json({ error: "Not found" }, { status: 404 });
    // i18n-ignore: status bodies no screen shows
    if (!access.canExport) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const record = await exportVisitor(access.site.id, id.data);
    // i18n-ignore: status bodies no screen shows
    if (!record) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return new Response(JSON.stringify(record, null, 2), {
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": `attachment; filename="visitor-${id.data}.json"`,
            "Cache-Control": "no-store",
            ...downloadTicketHeaders(request)
        }
    });
}
