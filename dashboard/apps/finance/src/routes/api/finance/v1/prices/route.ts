/**
 * GET /api/finance/v1/prices[?org=<id>&view=attention|all&search=]: supplier
 * prices per kg, litre or unit, newest first, with the change against the
 * last comparable one. `attention` (the default) answers only rises and the
 * prices held for review. Scope `finance.view`.
 */

import { apiRoute } from "../../../../../lib/api";
import { readPrices } from "../../../../../lib/prices";
import { priceListInput } from "../../../../../model/schemas";

export const GET = apiRoute({ scope: "finance.view", write: false }, async ({ actor, url }) => {
    const input = priceListInput.parse({ view: url.searchParams.get("view") ?? undefined, search: url.searchParams.get("search") ?? undefined });
    const page = await readPrices(actor, input);
    return { thresholdBps: page.thresholdBps, alerts: page.alerts, reviews: page.reviews, prices: page.rows };
});
