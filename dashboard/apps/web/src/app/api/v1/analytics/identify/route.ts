/**
 * POST /api/v1/analytics/identify - name a visitor of a site from a server.
 *
 * Authenticated with an API key from Account > API keys that holds
 * `analytics.write`. Traits are merged into what the site already knows about the
 * person and never replace it; a trait sent as null is removed. An `anonymousId`
 * ties an id the site used before sign-in to the person.
 */

import { identifyRequestSchema } from "@polaris/core";
import { identifyVisitor } from "@/lib/analytics-visitors";
import { withKeyUsage } from "@/lib/api-usage/recorder";
import { authorizeAnalyticsWrite } from "@/lib/analytics-write-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withKeyUsage(async (request: Request): Promise<Response> => {
    const checked = await authorizeAnalyticsWrite(request, identifyRequestSchema);
    if (checked instanceof Response) return checked;
    const { body, access } = checked;
    const { visitorId } = await identifyVisitor(access.site.id, body);
    return Response.json({ ok: true, visitorId });
});
