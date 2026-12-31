/** A schedule read out in the reader's language. */

import { describe, expect, it } from "vitest";
import en from "../../messages/en-US/common.json";
import es from "../../messages/es-ES/common.json";
import { renderToStaticMarkup } from "react-dom/server";
import { useCronWords } from "@/components/use-cron-words";
import { I18nProvider } from "@/components/i18n/i18n-provider";

function Words({ schedule }: { schedule: string }) {
    return <>{useCronWords()(schedule)}</>;
}

const said = (schedule: string, locale: "en-US" | "es-ES" = "en-US") =>
    renderToStaticMarkup(
        <I18nProvider
            locale={locale}
            messages={{ common: locale === "en-US" ? en : es } as never}
        >
            <Words schedule={schedule} />
        </I18nProvider>
    );

describe("a schedule in words", () => {
    it.each([
        ["0 9 * * 1-5", /^Monday to Friday at 0?9:00/],
        ["30 6 * * *", /^Every day at 0?6:30/],
        ["0 9 * * 1,4", /^Every Monday and Thursday at 0?9:00/],
        ["0 9 * * sat,sun", /^Every Saturday and Sunday at 0?9:00/],
        ["0 8,20 1 * *", /^Day 1 of each month at 0?8:00.* and /],
        ["*/15 * * * *", /^Every 15 minutes$/],
        ["*/10 * * * 1-5", /^Every 10 minutes, Monday to Friday$/],
        ["* * * * *", /^Every minute$/],
        ["0 */6 * * *", /^Every 6 hours$/],
        ["@hourly", /^Every hour$/],
        ["5 * * * *", /^Every hour at minute 5$/]
    ])("says %s", (schedule, words) => {
        expect(said(schedule)).toMatch(words);
    });

    it("says it in the reader's language", () => {
        expect(said("0 9 * * 1-5", "es-ES")).toMatch(/^Lunes a viernes a las 0?9:00/);
        expect(said("*/15 * * * *", "es-ES")).toBe("Cada 15 minutos");
    });

    it.each(["0 9 1 * MON", "0 0 1 1 *", "1,2,3,7,9 * * * *", "0 25 * * *", "nonsense"])(
        "keeps %s as it was written",
        (schedule) => {
            expect(said(schedule)).toBe(schedule);
        }
    );
});
