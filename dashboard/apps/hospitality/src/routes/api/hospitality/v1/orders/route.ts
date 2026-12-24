/**
 * `GET /api/hospitality/v1/orders`: orders of any day, oldest change first,
 * a page at a time - filtered by venue, status, when they were opened and
 * what changed since a time. Needs `hospitality.use`, as the floor.
 */

import { z } from "zod";
import { apiRoute, notFound, parseQuery } from "../../../../../lib/api";
import { readOrderPage, venueExists } from "../../../../../lib/api-reads";
import { cursorParam, instant, ORDER_STATUSES, takeParam, timeCursor, uuid } from "../../../../../model/api";

const query = z.object({
    venueId: uuid.optional(),
    status: z.enum(ORDER_STATUSES).optional(),
    from: instant.optional(),
    to: instant.optional(),
    updatedSince: instant.optional(),
    take: takeParam(),
    cursor: cursorParam(timeCursor)
});

export const GET = apiRoute({ scope: "hospitality.orders.read", weight: "read" }, async (call) => {
    const q = parseQuery(call, query);
    if (q.venueId && !(await venueExists(q.venueId, call.caller.userId))) notFound();
    return {
        body: await readOrderPage({
            venueId: q.venueId ?? null,
            status: q.status ?? null,
            from: q.from ?? null,
            to: q.to ?? null,
            updatedSince: q.updatedSince ?? null,
            take: q.take,
            after: q.cursor,
            userId: call.caller.userId
        })
    };
});
