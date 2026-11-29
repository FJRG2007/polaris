"use server";

/**
 * The owner's sales report. Only whoever runs the venue (`hospitality.manage`)
 * reads it - a linked device never does, whatever its role - and the screen
 * offers the tab from the same check. The input is validated first.
 */

import * as reports from "../lib/reports";
import { reportInput } from "../model/report-ranges";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import type { SalesReport } from "../model/report-shape";

export async function readReportAction(raw: unknown): Promise<Outcome<{ report: SalesReport | null }>> {
    const input = reportInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.manage", async () => ({ report: await reports.readReport(input.data) }));
}
