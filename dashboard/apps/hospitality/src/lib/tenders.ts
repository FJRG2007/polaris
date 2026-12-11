/**
 * A venue's tenders and tip settings, read once per step that needs them.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { inDrawer, readTenders, refundAs, type Tender } from "../model/tenders";

export async function venueTenders(venueId: string): Promise<Tender[]> {
    const row = await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { tenders: true } });
    return readTenders(row?.tenders);
}

/** The drawer and refund rules a list of tenders sets, as the pure models take them. */
export function tenderRules(tenders: readonly Tender[]) {
    return { drawer: (method: string) => inDrawer(method, tenders), as: (method: string) => refundAs(method, tenders) };
}
