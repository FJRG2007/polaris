/**
 * The review numbers of a period, above the per-repository table. A plain
 * component: the period is in the address, so switching it is a link.
 */

import Link from "next/link";
import { cn, settingType } from "@polaris/ui";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { PERIODS, type Period, type ReviewAnalytics } from "@/lib/code-review/analytics";

/** Seconds as the shortest reading that still says it. */
export function duration(t: NamespaceTranslator<"polar">, seconds: number): string {
    if (seconds < 90)
        return t("codeReview.analytics.seconds", { count: Math.max(1, Math.round(seconds)) });
    const minutes = Math.round(seconds / 60);
    if (minutes < 90) return t("codeReview.analytics.minutes", { count: minutes });
    return t("codeReview.analytics.hours", { count: Math.round(minutes / 60) });
}

export function AnalyticsPanel({
    t,
    days,
    data
}: {
    t: NamespaceTranslator<"polar">;
    days: Period;
    data: ReviewAnalytics;
}) {
    const closed = data.fixed + data.dismissed;
    const tiles = [
        { label: t("codeReview.analytics.reviews"), value: String(data.reviews) },
        {
            label: t("codeReview.analytics.firstReview"),
            value:
                data.firstReviewSeconds === null ? "-" : duration(t, data.firstReviewSeconds)
        },
        {
            label: t("codeReview.analytics.accepted"),
            value: closed === 0 ? "-" : `${Math.round((data.fixed / closed) * 100)}%`,
            hint: t("codeReview.analytics.acceptedOf", {
                fixed: data.fixed,
                dismissed: data.dismissed
            })
        },
        { label: t("codeReview.analytics.open"), value: String(data.open) }
    ];
    const most = Math.max(1, ...data.bySeverity.map((row) => row.count));
    const found = data.bySeverity.reduce((sum, row) => sum + row.count, 0);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <nav
                className="flex w-fit gap-1 rounded-md border border-border p-0.5"
                aria-label={t("codeReview.analytics.period")}
            >
                {PERIODS.map((value) => (
                    <Link
                        key={value}
                        href={`/polar/code-review/usage?days=${value}`}
                        aria-current={value === days ? "page" : undefined}
                        className={cn(
                            settingType.small,
                            "rounded px-3 py-1",
                            value === days
                                ? "bg-muted font-medium text-foreground"
                                : "text-muted-foreground hover:text-foreground"
                        )}
                    >
                        {t("codeReview.analytics.days", { days: value })}
                    </Link>
                ))}
            </nav>
            <dl className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
                {tiles.map((tile) => (
                    <div
                        key={tile.label}
                        className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-card p-3"
                    >
                        <dt className={settingType.hint}>{tile.label}</dt>
                        <dd className="text-2xl font-semibold tabular-nums">{tile.value}</dd>
                        {tile.hint ? <dd className={settingType.hint}>{tile.hint}</dd> : null}
                    </div>
                ))}
            </dl>
            <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3">
                <h3 className={cn(settingType.body, "font-medium")}>
                    {t("codeReview.analytics.bySeverity")}
                </h3>
                {found === 0 ? (
                    <p className={settingType.hint}>{t("codeReview.analytics.noFindings")}</p>
                ) : (
                    <ul className="flex flex-col gap-1.5">
                        {data.bySeverity.map((row) => (
                            <li
                                key={row.severity}
                                className={cn(settingType.small, "flex items-center gap-2")}
                            >
                                <span className="w-20 shrink-0 truncate">
                                    {t(`codeReview.analytics.severity.${row.severity}`)}
                                </span>
                                <span className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                                    <span
                                        className="block h-full rounded-full bg-primary"
                                        style={{ width: `${(row.count / most) * 100}%` }}
                                    />
                                </span>
                                <span className="w-10 shrink-0 text-end tabular-nums">
                                    {row.count}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
}
