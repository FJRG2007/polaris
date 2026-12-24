/**
 * POST /api/v1/analytics/events - record an event for a visitor from a server.
 *
 * Authenticated like `identify`. The event is attached to the person's visit of the
 * day, and the person is made when they were not known yet.
 */

import { trackRequestSchema } from "@polaris/core";
import { trackVisitorEvent } from "@/lib/analytics-visitors";
import { withKeyUsage } from "@/lib/api-usage/recorder";
import { authorizeAnalyticsWrite } from "@/lib/analytics-write-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(async (request: Request): Promise<Response> => {
    const checked = await authorizeAnalyticsWrite(request, trackRequestSchema);
    if (checked instanceof Response) return checked;
    const { body, access } = checked;
    await trackVisitorEvent(access.site.id, body);
    return Response.json({ ok: true });
});
