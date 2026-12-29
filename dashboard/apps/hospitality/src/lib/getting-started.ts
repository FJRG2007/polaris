/**
 * The facts behind the home's "Getting started" list (model/getting-started):
 * one existence check per step, each bounded to a single row, so it costs the
 * same on a venue with ten products or ten thousand.
 *
 * Server-only.
 */

import { prisma, inVenueCatalog } from "./catalog-owner";
import { tillPrinterReady } from "./printing";
import { missingForReceipt, needsBusinessData } from "../model/business-data";
import type { SetupFacts } from "../model/getting-started";

export async function readSetupFacts(venueId: string): Promise<SetupFacts> {
    const [products, staff, devices, tables, venue, printer] = await Promise.all([
        inVenueCatalog(venueId, () => prisma.hospitalityProduct.count({ take: 1 })),
        prisma.hospitalityStaff.count({ where: { venueId, active: true }, take: 1 }),
        prisma.hospitalityDevice.count({ where: { venueId, revokedAt: null }, take: 1 }),
        prisma.hospitalityTable.count({ where: { room: { venueId } }, take: 1 }),
        prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { country: true, taxRates: true, businessName: true, taxId: true, address: true } }),
        tillPrinterReady(venueId)
    ]);
    return {
        business: venue && needsBusinessData(venue.country) ? missingForReceipt(venue).length === 0 && venue.address.trim() !== "" : null,
        products: products > 0,
        printer,
        staff: staff > 0,
        device: devices > 0,
        taxes: !!venue && (venue.country !== "" || venue.taxRates !== null),
        tables: tables > 0
    };
}
