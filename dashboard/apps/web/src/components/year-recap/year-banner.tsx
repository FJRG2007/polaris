/** The entry in the app shell, December 1 to January 15: one line, dismissed for good on this device. */

import * as core from "@polaris/core";
import { recapEnabled } from "@/lib/recap/service";
import { getTranslations } from "@/lib/i18n/request";
import { YearBannerStrip } from "./year-banner-strip";

export async function YearBanner({ userId }: { userId: string }) {
    const year = core.announcedRecapYear(new Date());
    // A banner is never worth a broken frame.
    if (year === null || !(await recapEnabled(userId).catch(() => false))) return null;
    const t = await getTranslations("year");
    return (
        <YearBannerStrip
            year={year}
            title={t("banner.title", { year })}
            open={t("banner.open")}
            dismiss={t("banner.dismiss")}
        />
    );
}
