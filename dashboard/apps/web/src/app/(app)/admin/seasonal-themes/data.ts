"use server";

import { requireAdmin } from "@/lib/session";
import { seasonPreviewFor } from "@/lib/seasonal-preview";
import { newYearDesign, seasonCalendar, seasonsAllowed } from "@/lib/seasonal-service";

/** The seasonal themes: the switch, the calendar and this session's preview. */
export async function loadSeasonalAdminAction() {
    const user = await requireAdmin();
    const [seasons, calendar, preview, newYear] = await Promise.all([
        seasonsAllowed(),
        seasonCalendar(),
        seasonPreviewFor(user.sessionId),
        newYearDesign()
    ]);
    return { seasons, calendar, preview, newYear };
}
