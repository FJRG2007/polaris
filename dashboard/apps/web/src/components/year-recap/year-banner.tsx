/**
 * The year in review in the app shell, December 1 to January 15: a chip in the
 * header, and one notification the first time the account is seen in the season.
 */

import * as core from "@polaris/core";
import { YearChip } from "./year-chip";
import { announceRecap } from "@/lib/recap/announce";
import { recapEnabled } from "@/lib/recap/service";
import { getTranslations } from "@/lib/i18n/request";

export async function YearBanner({ userId }: { userId: string }) {
    const year = core.announcedRecapYear(new Date());
    // Neither is ever worth a broken frame.
    if (year === null || !(await recapEnabled(userId).catch(() => false))) return null;
    await announceRecap(userId, year).catch((caught: unknown) =>
        console.warn("polaris: the year's recap was not announced:", caught)
    );
    const t = await getTranslations("year");
    return (
        <YearChip year={year} title={t("banner.title", { year })} dismiss={t("banner.dismiss")} />
    );
}
