/** On the profile: the year being announced, and every past one that was made. */

import Link from "next/link";
import { Button } from "@polaris/ui";
import * as core from "@polaris/core";
import { getTranslations } from "@/lib/i18n/request";
import { recapEnabled, recapYears } from "@/lib/recap/service";

export async function YearCard({ userId }: { userId: string }) {
    const latest = core.latestRecapYear(new Date());
    if (latest === null) return null;
    const [kept, enabled] = await Promise.all([recapYears(userId), recapEnabled(userId)]);
    const years = [...new Set([latest, ...kept])];
    const t = await getTranslations("year");
    return (
        <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-4">
            <div className="flex min-w-0 flex-col gap-1">
                <h2 className="text-sm font-medium">{t("card.title")}</h2>
                <p className="text-xs text-muted-foreground">
                    {enabled ? t("card.body") : t("optedOut")}
                </p>
            </div>
            <div className="flex flex-wrap gap-2">
                {years.map((year) => (
                    <Button key={year} asChild size="sm" variant="secondary">
                        <Link href={`/year?year=${year}`} prefetch={false}>
                            {t("card.open", { year })}
                        </Link>
                    </Button>
                ))}
            </div>
        </section>
    );
}
