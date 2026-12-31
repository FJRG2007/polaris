"use client";

import { useCallback, useMemo } from "react";
import { createDisplayFormat } from "@polaris/core";
import { cronWords, type CronPhrases } from "@/lib/cron-words";
import { useDisplayFormat } from "@/components/display-format";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";

/** Reads a cron schedule out in the reader's language and clock, and gives the
 *  expression back when words would not say it. */
export function useCronWords(): (expression: string) => string {
    const t = useTranslations("common");
    const locale = useLocale();
    const { preferences } = useDisplayFormat();
    const say = useMemo((): CronPhrases => {
        // The hour is the schedule's own zone's, so it is not moved to the reader's.
        const clock = createDisplayFormat({ ...preferences, timeZone: "UTC" });
        const weekday = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
        const list = new Intl.ListFormat(locale, { type: "conjunction" });
        return {
            minutes: (count) => t("schedule.minutes", { count }),
            hours: (count) => t("schedule.hours", { count }),
            hourly: (minute) =>
                minute === 0 ? t("schedule.hourly") : t("schedule.hourlyAt", { minute }),
            at: (days, times) => t("schedule.at", { days, times }),
            on: (often, days) => t("schedule.on", { often, days }),
            everyDay: t("schedule.everyDay"),
            workdays: t("schedule.workdays"),
            each: (days) => t("schedule.each", { days }),
            monthDays: (days, count) => t("schedule.monthDays", { days, count }),
            time: (hour, minute) => clock.time(new Date(Date.UTC(2026, 0, 4, hour, minute))),
            // 4 January 2026 is a Sunday.
            weekday: (day) => weekday.format(new Date(Date.UTC(2026, 0, 4 + day))),
            list: (items) => list.format(items)
        };
    }, [t, locale, preferences]);
    return useCallback((expression) => cronWords(expression, say) ?? expression.trim(), [say]);
}
