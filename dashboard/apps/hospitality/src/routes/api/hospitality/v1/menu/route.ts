/**
 * `GET /api/hospitality/v1/menu?venueId=`: the menu as one venue sells it -
 * its categories, and its products a page at a time with the venue's price,
 * whether it can be ordered there now ("86"), allergens, modifiers, when it
 * is sold and its translations. Needs `hospitality.use`, as the menu screen.
 */

import { z } from "zod";
import { readMenu } from "../../../../../lib/catalog";
import { shelfForUser } from "../../../../../lib/shelf";
import { apiRoute, notFound, parseQuery } from "../../../../../lib/api";
import { cursorParam, encodeCursor, takeParam, uuid } from "../../../../../model/api";

/** The most products one page carries: a menu is read whole and handed out in pages. */
const MENU_PAGE_MAX = 500;

const query = z.object({ venueId: uuid.optional(), take: takeParam(MENU_PAGE_MAX, 200), cursor: cursorParam(uuid) });

export const GET = apiRoute({ scope: "hospitality.menu.read", weight: "read" }, async (call) => {
    const q = parseQuery(call, query);
    const menu = await readMenu(q.venueId ?? null, await shelfForUser(call.caller.userId));
    const venue = menu.venues.find((v) => v.id === menu.venueId);
    // An id that names no venue is never answered with another venue's menu.
    if (!venue || (q.venueId && venue.id !== q.venueId)) notFound();
    const start = q.cursor ? menu.products.findIndex((p) => p.id === q.cursor) + 1 : 0;
    if (q.cursor && start === 0) notFound();
    const page = menu.products.slice(start, start + q.take);
    const last = page[page.length - 1];
    return {
        body: {
            venue: { id: venue.id, name: venue.name, currency: venue.currency, pricesIncludeTax: venue.pricesIncludeTax },
            categories: menu.categories.map((c) => ({ id: c.id, name: c.name, color: c.color, icon: c.icon ?? "utensils", station: c.station, imageUrl: c.imageUrl ?? null, translations: c.translations ?? {}, schedule: c.schedule ?? null })),
            data: page.map((p) => ({
                id: p.id,
                categoryId: p.categoryId,
                name: p.name,
                description: p.description,
                price: p.price,
                menuPrice: p.menuPrice,
                taxRateBp: p.taxRateBp,
                taxClass: p.taxClass,
                allergens: p.allergens,
                sku: p.sku,
                imageUrl: p.imageUrl,
                modifiers: p.modifiers,
                available: p.available,
                schedule: p.schedule ?? null,
                translations: p.translations ?? {},
                setMenu: p.setMenu ?? null
            })),
            nextCursor: last && start + q.take < menu.products.length ? encodeCursor(last.id) : null
        }
    };
});
