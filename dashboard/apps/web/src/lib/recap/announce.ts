/**
 * The one notice that somebody's year in review can be watched. A marker a
 * person a year is claimed before it is sent, so two tabs, two servers or a
 * deleted notice never bring it back.
 */

import { notify } from "@/lib/notifications/dispatch";
import { getTranslations } from "@/lib/i18n/request";
import { getSetting, swapSetting } from "@/lib/setting-store";

export async function announceRecap(userId: string, year: number): Promise<void> {
    const key = `year.recap.announced.${year}.${userId}`;
    if ((await getSetting(key)) !== null) return;
    const t = await getTranslations("year");
    if (!(await swapSetting(key, null, new Date().toISOString()))) return;
    await notify({
        userId,
        event: "year.recap",
        title: t("notice.title", { year }),
        body: t("notice.body"),
        href: "/year"
    });
}
