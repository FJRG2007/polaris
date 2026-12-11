/**
 * `GET /api/hospitality/v1/stock/items?venueId=`: stock items with what is
 * on hand at one venue (base units: unit, g or ml), searched and paged on
 * the server. Needs `hospitality.manage`, as the stock screen.
 */

import { z } from "zod";
import { readItems } from "../../../../../../lib/stock";
import { shelfForUser, venueShelfWhere } from "../../../../../../lib/shelf";
import { apiRoute, notFound, parseQuery } from "../../../../../../lib/api";
import { itemQuery } from "../../../../../../model/stock-schemas";
import { cursorParam, encodeCursor, PAGE_MAX, takeParam, uuid } from "../../../../../../model/api";

const query = z.object({
    venueId: uuid.optional(),
    q: z.string().max(80).optional(),
    category: z.string().max(60).optional(),
    low: z.enum(["true", "false"]).optional(),
    take: takeParam(PAGE_MAX, 100),
    cursor: cursorParam(uuid)
});

export const GET = apiRoute({ scope: "hospitality.stock.read", weight: "read" }, async (call) => {
    const q = parseQuery(call, query);
    const view = await readItems(itemQuery.parse({ venueId: q.venueId ?? null, q: q.q ?? "", category: q.category ?? "", low: q.low === "true", take: q.take, after: q.cursor }), venueShelfWhere(await shelfForUser(call.caller.userId)));
    if (!view) notFound();
    const last = view.items[view.items.length - 1];
    return {
        body: {
            venue: { id: view.venue.id, name: view.venue.name, currency: view.venue.currency },
            value: view.value,
            lowCount: view.lowCount,
            data: view.items,
            nextCursor: view.more && last ? encodeCursor(last.id) : null
        }
    };
});
