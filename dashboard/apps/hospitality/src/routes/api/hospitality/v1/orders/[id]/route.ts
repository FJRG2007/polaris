/**
 * `GET /api/hospitality/v1/orders/{id}`: one order with its lines, totals,
 * payments, refunds and invoices. Needs `hospitality.use`.
 */

import { apiRoute, notFound } from "../../../../../../lib/api";
import { readApiOrder } from "../../../../../../lib/api-reads";
import { uuid } from "../../../../../../model/api";

export const GET = apiRoute({ scope: "hospitality.orders.read", weight: "read" }, async (call) => {
    const id = uuid.safeParse(call.params.id);
    const order = id.success ? await readApiOrder(id.data, call.caller.userId) : null;
    if (!order) notFound();
    return { body: order };
});
