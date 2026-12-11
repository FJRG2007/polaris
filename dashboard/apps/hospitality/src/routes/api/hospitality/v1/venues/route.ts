/**
 * `GET /api/hospitality/v1/venues`: the venues, in the menu's order, a page
 * at a time. Needs `hospitality.use`. See docs/developers/hospitality-api.md.
 */

import { z } from "zod";
import { apiRoute, parseQuery } from "../../../../../lib/api";
import { readVenuePage } from "../../../../../lib/api-reads";
import { cursorParam, takeParam, uuid } from "../../../../../model/api";

const query = z.object({ take: takeParam(), cursor: cursorParam(uuid) });

export const GET = apiRoute({ scope: "hospitality.venues.read", weight: "read" }, async (call) => {
    const q = parseQuery(call, query);
    return { body: await readVenuePage({ take: q.take, after: q.cursor, userId: call.caller.userId }) };
});
