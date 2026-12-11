/**
 * GET /api/finance/v1/venues[?org=<id>]: the venues linked to these books.
 * GET /api/finance/v1/venues?linkId=<id>&from=YYYY-MM&to=YYYY-MM: one venue's
 * figures for those months - sales, purchases, food cost, margin, average
 * ticket, tips, refunds, by day and month, and price alerts. Scope
 * `finance.view`.
 */

import { apiRoute } from "../../../../../lib/api";
import { listVenueLinks, readVenueMetrics } from "../../../../../lib/venues";
import { venueMetricsInput } from "../../../../../model/schemas";

export const GET = apiRoute({ scope: "finance.view", write: false }, async ({ actor, url }) => {
    const linkId = url.searchParams.get("linkId");
    if (!linkId) return { venues: await listVenueLinks(actor) };
    const input = venueMetricsInput.parse({ linkId, from: url.searchParams.get("from"), to: url.searchParams.get("to") });
    return { venue: await readVenueMetrics(actor, input.linkId, input.from, input.to) };
});
