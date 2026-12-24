"use server";

/**
 * The owner's sales report. Only whoever runs the venue (`hospitality.manage`)
 * reads it - a linked device never does, whatever its role - and the screen
 * offers the tab from the same check. The input is validated first. With
 * `all`, every venue's report added up per currency, when there is more than one.
 */

import * as reports from "../lib/reports";
import { reportInput } from "../model/report-ranges";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import { openVenueShelf, venueShelfWhere } from "../lib/shelf";
import type { SalesReport } from "../model/report-shape";
import type { AllVenuesReport } from "../model/report-venues";

export async function readReportAction(raw: unknown): Promise<Outcome<{ report: SalesReport | null; all: AllVenuesReport | null; venues: reports.VenueChoice[] }>> {
    const input = reportInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.reports.read", async (user) => reports.readReports(input.data, new Date(), venueShelfWhere(await openVenueShelf(user))));
}
