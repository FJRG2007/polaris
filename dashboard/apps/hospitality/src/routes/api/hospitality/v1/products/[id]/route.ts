/**
 * `PATCH /api/hospitality/v1/products/{id}`: a product sold out or back on
 * ("86"), at one venue or on the whole menu, and its menu price.
 *
 * The scope is the menu screen's: at one venue a waiter may switch it
 * (`hospitality.use`), the whole menu and the price are the manager's
 * (`hospitality.manage`). The price is changed as a bulk change of one
 * product - from `expectedPrice` (or the price now) to `price`, refused with
 * 409 when it moved since, and on the menu's trail for Undo.
 */

import { z } from "zod";
import { adoptVenueCatalog, prisma } from "../../../../../../lib/catalog-owner";
import { HospitalityRefusal } from "../../../../../../lib/outcome";
import { setAvailability, setMenuPrice } from "../../../../../../lib/catalog";
import { venueExists } from "../../../../../../lib/api-reads";
import { apiRoute, need, notFound, parseBody } from "../../../../../../lib/api";
import { uuid } from "../../../../../../model/api";

const cents = z.number().int().min(0).max(100_000_000);

const body = z
    .object({
        /** Where `available` applies; absent: the whole menu. */
        venueId: uuid.nullable().default(null),
        available: z.boolean().optional(),
        price: cents.optional(),
        expectedPrice: cents.optional()
    })
    .strict()
    .refine((b) => b.available !== undefined || b.price !== undefined, { path: ["available"] });

export const PATCH = apiRoute({ scope: "hospitality.menu.availability", weight: "write" }, async (call) => {
    const id = uuid.safeParse(call.params.id);
    if (!id.success) notFound();
    const input = await parseBody(call.request, body);
    if (input.price !== undefined || (input.available !== undefined && input.venueId === null)) need(call.caller, "hospitality.menu.write");
    if (input.venueId) {
        if (!(await venueExists(input.venueId, call.caller.userId))) notFound();
        await adoptVenueCatalog(input.venueId);
    }
    const product = await prisma.hospitalityProduct.findUnique({ where: { id: id.data }, select: { id: true, price: true } });
    if (!product) notFound();
    // The price first: it is the half that can be refused, and nothing is changed then.
    // Already that price: the same request sent again, not a price that moved.
    if (input.price !== undefined && input.price !== product.price) {
        const seen = input.expectedPrice ?? product.price;
        if (seen !== product.price) throw new HospitalityRefusal("prices.moved");
        await setMenuPrice(product.id, seen, input.price, call.caller.actor);
    }
    if (input.available !== undefined) await setAvailability(product.id, input.venueId, input.available, call.caller.actor.id);
    const [now, own] = await Promise.all([
        prisma.hospitalityProduct.findUniqueOrThrow({ where: { id: product.id }, select: { id: true, price: true, available: true } }),
        input.venueId ? prisma.hospitalityPriceOverride.findUnique({ where: { venueId_productId: { venueId: input.venueId, productId: product.id } }, select: { available: true, price: true } }) : null
    ]);
    return {
        body: {
            id: now.id,
            menuPrice: now.price,
            availableOnMenu: now.available,
            ...(input.venueId ? { venueId: input.venueId, price: own?.price ?? now.price, available: now.available && (own?.available ?? true) } : {})
        }
    };
});
