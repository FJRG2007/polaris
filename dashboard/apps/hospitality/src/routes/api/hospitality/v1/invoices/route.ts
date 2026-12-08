/**
 * `GET /api/hospitality/v1/invoices`: the book of full and rectifying
 * invoices, in the order they were issued, each one whole, a page at a time.
 * Needs `hospitality.manage`, as the book on the reports screen.
 */

import { z } from "zod";
import { apiRoute, notFound, parseQuery } from "../../../../../lib/api";
import { venueExists } from "../../../../../lib/api-reads";
import { INVOICE_PAGE_MAX, readInvoicePage } from "../../../../../lib/invoices";
import { cursorParam, encodeCursor, instant, takeParam, timeCursor, uuid } from "../../../../../model/api";

const query = z.object({
    venueId: uuid.optional(),
    from: instant.optional(),
    to: instant.optional(),
    take: takeParam(INVOICE_PAGE_MAX),
    cursor: cursorParam(timeCursor)
});

export const GET = apiRoute({ scope: "hospitality.reports.read", weight: "read" }, async (call) => {
    const q = parseQuery(call, query);
    if (q.venueId && !(await venueExists(q.venueId, call.caller.userId))) notFound();
    const page = await readInvoicePage({ venueId: q.venueId ?? null, from: q.from ?? null, to: q.to ?? null, take: q.take, after: q.cursor, userId: call.caller.userId });
    const last = page.invoices[page.invoices.length - 1];
    return { body: { data: page.invoices, nextCursor: page.more && last ? encodeCursor({ t: last.issuedAt, i: last.id }) : null } };
});
