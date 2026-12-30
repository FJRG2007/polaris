/** The public page's charts, drawn on the server as plain SVG. No hooks. */

import type { Chart } from "../lib/metrics";
import type { StatusTranslator } from "../lib/i18n";
import { PERIODS, polyline, type Period } from "../model/metrics";

const WIDTH = 600;
const HEIGHT = 80;

function Plot({ chart, t, locale }: { chart: Chart; t: StatusTranslator; locale: string }) {
    const format = (value: number) =>
        `${value.toLocaleString(locale, {
            maximumFractionDigits: chart.decimals,
            minimumFractionDigits: chart.decimals
        })}${chart.unit ? ` ${chart.unit}` : ""}`;
    const last = chart.points[chart.points.length - 1];
    const top = Math.max(...chart.points.map((point) => point.value));
    return (
        <figure className="space-y-1 rounded-lg border border-border bg-card p-4">
            <figcaption className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-sm font-medium" title={chart.name}>
                    {chart.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                    {last ? format(last.value) : t("public.noData")}
                </span>
            </figcaption>
            {last ? (
                <>
                    <svg
                        viewBox={`0 -2 ${WIDTH} ${HEIGHT + 4}`}
                        preserveAspectRatio="none"
                        className="h-20 w-full text-primary"
                        role="img"
                        aria-label={`${chart.name}: ${format(last.value)}`}
                    >
                        <polyline
                            points={polyline(chart.points, chart.from, chart.to, WIDTH, HEIGHT)}
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            vectorEffect="non-scaling-stroke"
                        />
                    </svg>
                    <p className="text-[0.6875rem] text-muted-foreground">
                        {t("metrics.peak", { value: format(top) })}
                    </p>
                </>
            ) : null}
        </figure>
    );
}

export function Charts({
    metrics,
    latency,
    period,
    base,
    t,
    locale
}: {
    metrics: readonly Chart[];
    latency: readonly Chart[];
    period: Period | null;
    base: string;
    t: StatusTranslator;
    locale: string;
}) {
    const answering = latency.filter((chart) => chart.points.length > 0);
    if (metrics.length === 0 && answering.length === 0) return null;
    return (
        <div className="mx-auto w-full max-w-3xl space-y-3 px-4 pb-8 sm:px-6">
            <nav className="flex flex-wrap gap-3 text-xs" aria-label={t("metrics.period")}>
                {PERIODS.map((value) => (
                    <a
                        key={value}
                        href={`${base}?period=${value}`}
                        aria-current={(period ?? "day") === value ? "true" : undefined}
                        className={
                            (period ?? "day") === value
                                ? "font-semibold"
                                : "text-muted-foreground underline"
                        }
                    >
                        {t(`metrics.periods.${value}`)}
                    </a>
                ))}
            </nav>
            {metrics.map((chart) => (
                <Plot key={chart.id} chart={chart} t={t} locale={locale} />
            ))}
            {answering.length > 0 ? (
                <h2 className="pt-2 text-sm font-semibold">{t("metrics.latency")}</h2>
            ) : null}
            {answering.map((chart) => (
                <Plot key={chart.id} chart={chart} t={t} locale={locale} />
            ))}
        </div>
    );
}
