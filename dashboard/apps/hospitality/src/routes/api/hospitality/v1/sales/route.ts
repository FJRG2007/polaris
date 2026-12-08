/**
 * `GET /api/hospitality/v1/sales`: the sales report of the reports screen,
 * for one venue (`venueId`, else the first) or every venue added up per
 * currency (`all=true`), over business days (`from`/`to`, or a `preset`).
 * Needs `hospitality.manage`, and counts against the reports budget.
 */

import { z } from "zod";
import { apiRoute, notFound, parseQuery } from "../../../../../lib/api";
import { readAllVenues, readReport } from "../../../../../lib/reports";
import { shelfForUser, venueShelfWhere } from "../../../../../lib/shelf";
import { REPORT_PRESETS, reportInput } from "../../../../../model/report-ranges";
import { uuid } from "../../../../../model/api";

const query = z.object({
    venueId: uuid.optional(),
    all: z.enum(["true", "false"]).optional(),
    preset: z.enum(REPORT_PRESETS).optional(),
    from: z.string().max(10).optional(),
    to: z.string().max(10).optional()
});

export const GET = apiRoute({ scope: "hospitality.reports.read", weight: "report" }, async (call) => {
    const q = parseQuery(call, query);
    // Days given are a custom range; one day alone is that day.
    const input = reportInput.parse({
        venueId: q.venueId ?? null,
        all: q.all === "true",
        preset: q.from ? "custom" : (q.preset ?? "today"),
        from: q.from,
        to: q.to ?? q.from
    });
    const shelf = venueShelfWhere(await shelfForUser(call.caller.userId));
    if (input.all) {
        const all = await readAllVenues(input, new Date(), shelf);
        if (!all) notFound();
        // Each venue's own report stays out: one call per venue reads it.
        return { body: { venues: all.venues, currencies: all.currencies, mixed: all.mixed, left: all.left } };
    }
    const report = await readReport(input, new Date(), shelf);
    if (!report) notFound();
    return { body: report };
});
