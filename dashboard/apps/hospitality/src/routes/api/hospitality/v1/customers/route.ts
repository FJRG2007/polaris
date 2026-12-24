/**
 * `GET /api/hospitality/v1/customers?venueId=`: the customers of a venue's
 * group, by name, a page at a time. A customer's phone, email and spend are
 * handed over only when they said yes to marketing; anyone else is their id
 * and name (model/api `customerForApi`). Needs `hospitality.manage`, as the
 * customers list.
 */

import { z } from "zod";
import { readCustomers } from "../../../../../lib/customers";
import { venueExists } from "../../../../../lib/api-reads";
import { apiRoute, notFound, parseQuery } from "../../../../../lib/api";
import { customerForApi, cursorParam, encodeCursor, nameCursor, takeParam, uuid } from "../../../../../model/api";

/** As the customers list: a hundred at most. */
const CUSTOMER_PAGE_MAX = 100;

const query = z.object({
    venueId: uuid,
    q: z.string().trim().max(120).optional(),
    take: takeParam(CUSTOMER_PAGE_MAX),
    cursor: cursorParam(nameCursor)
});

export const GET = apiRoute({ scope: "hospitality.customers.manage", weight: "read" }, async (call) => {
    const q = parseQuery(call, query);
    if (!(await venueExists(q.venueId, call.caller.userId))) notFound();
    const page = await readCustomers(q.venueId, { query: q.q ?? "", take: q.take, after: q.cursor ? { name: q.cursor.n, id: q.cursor.i } : null });
    const last = page.customers[page.customers.length - 1];
    return { body: { data: page.customers.map(customerForApi), nextCursor: page.more && last ? encodeCursor({ n: last.name, i: last.id }) : null } };
});
