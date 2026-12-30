/**
 * The MCP resources the manifest declares (`mcpResources` in package.json),
 * read. The dashboard has already checked the caller holds the resource's
 * permission and matched the address; these only read.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma, asCatalogOwner } from "./catalog-owner";
import { hospitalityT } from "./i18n";
import { stampOrg, shelfForUser, venueIsOnShelf } from "./shelf";
import type { AppHostTypes } from "@polaris/app-host";

type AppMcpResourceHandler = AppHostTypes["AppMcpResourceHandler"];

/** The most products the menu resource lists. */
const MAX_PRODUCTS = 500;

/** The menu: each category with its products, prices in cents, and whether each can be ordered. */
const menu: AppMcpResourceHandler = async (_values, context) => {
    const owner = stampOrg(await shelfForUser(context.userId));
    const categories = await asCatalogOwner(owner, async () => await prisma.hospitalityCategory.findMany({
        orderBy: { position: "asc" },
        select: {
            id: true,
            name: true,
            products: {
                orderBy: { position: "asc" },
                take: MAX_PRODUCTS,
                select: { id: true, name: true, price: true, allergens: true, available: true }
            }
        }
    }));
    return { data: { categories } };
};

/** One order with its lines: what was asked, how many, at what price, and where each line stands. */
const order: AppMcpResourceHandler = async (values, context) => {
    const orderId = z.string().uuid().safeParse(values.orderId);
    if (!orderId.success) return { refused: (await hospitalityT())("automation.notAnOrder") };
    const found = await prisma.hospitalityOrder.findUnique({
        where: { id: orderId.data },
        select: {
            id: true,
            venueId: true,
            label: true,
            status: true,
            covers: true,
            waiterName: true,
            total: true,
            openedAt: true,
            closedAt: true,
            lines: {
                orderBy: { course: "asc" },
                select: { name: true, quantity: true, unitPrice: true, note: true, course: true, status: true }
            }
        }
    });
    // An order of another organization's venue reads as gone.
    if (!found || !(await venueIsOnShelf(await shelfForUser(context.userId), found.venueId))) return { refused: (await hospitalityT())("automation.orderGone") };
    return { data: found };
};

export const hospitalityMcpResources: Readonly<Record<string, AppMcpResourceHandler>> = {
    hospitality_menu: menu,
    hospitality_order: order
};
