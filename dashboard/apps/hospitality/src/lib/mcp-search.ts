/**
 * What `polaris_search` finds in Hospitality, as the manifest declares it
 * (`mcpSearch` in package.json). The dashboard has already checked the caller
 * holds the provider's permission, and checks every hit before ranking it.
 *
 * Server-only.
 */

import { stampOrg, shelfForUser } from "./shelf";
import { prisma, asCatalogOwner } from "./catalog-owner";
import type { AppHostTypes } from "@polaris/app-host";

type AppMcpSearchHandler = AppHostTypes["AppMcpSearchHandler"];

/** Products whose name, code or description has the query, menu order first; each one's availability next. */
const products: AppMcpSearchHandler = async (query, caller, limit) => {
    const owner = stampOrg(await shelfForUser(caller.userId));
    const words = query.trim().slice(0, 100);
    const rows = await asCatalogOwner(owner, async () => await prisma.hospitalityProduct.findMany({
        where: words
            ? {
                  OR: [
                      { name: { contains: words, mode: "insensitive" } },
                      { sku: { equals: words } },
                      { description: { contains: words, mode: "insensitive" } }
                  ]
              }
            : {},
        orderBy: { position: "asc" },
        take: limit,
        select: { id: true, name: true, sku: true, available: true }
    }));
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        keywords: [row.sku, row.available ? null : "unavailable"],
        next: [{ tool: "hospitality_product_availability", args: { productId: row.id } }]
    }));
};

export const hospitalityMcpSearch: Readonly<Record<string, AppMcpSearchHandler>> = {
    "hospitality.products": products
};
