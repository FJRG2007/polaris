/**
 * `GET /api/hospitality/v1/invoices/{id}`: one full or rectifying invoice,
 * whole. Needs `hospitality.manage`.
 */

import { apiRoute, notFound } from "../../../../../../lib/api";
import { readInvoice } from "../../../../../../lib/invoices";
import { uuid } from "../../../../../../model/api";

export const GET = apiRoute({ scope: "hospitality.reports.read", weight: "read" }, async (call) => {
    const id = uuid.safeParse(call.params.id);
    const invoice = id.success ? await readInvoice(id.data) : null;
    if (!invoice) notFound();
    return { body: invoice };
});
