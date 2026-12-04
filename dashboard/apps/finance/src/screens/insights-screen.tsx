"use client";

/**
 * Insights: the health score with what lowers it, net worth, what is safe to
 * spend until the month ends, and the balance over the next 90 days from what
 * is scheduled (subscriptions at their real cost, confirmed recurring
 * movements, debt payments), with its lowest point and the next charges.
 * Everything is in the shelf's own currency; accounts in another one are
 * named rather than converted.
 */

import { useCallback, useContext } from "react";
import { withScenario } from "../model/scenario";
import { ScenarioPanel, useScenario } from "./scenario-panel";
import { hostUi } from "@polaris/app-host/client";
import { Badge, Skeleton, cn } from "@polaris/ui";
import { ReadFailed, RowsSkeleton } from "./parts";
import type { InsightsView } from "../model/views";
import { readInsightsAction } from "../actions/books";
import { ShelfContext, unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import { Calculators, OccurrenceActions, PeriodChart, ReportButton, SkippedList } from "./insights-extras";

function Tile({ label, value, hint, tone }: { label: string; value: string | null; hint?: string; tone?: "good" | "bad" }) {
    return (
        <div className="flex min-w-0 flex-col gap-1 rounded-lg border p-3">
            <span className="truncate text-xs text-muted-foreground" title={label}>{label}</span>
            {value === null ? <Skeleton className="h-6 w-24" /> : <span className={cn("truncate text-lg font-semibold tabular-nums", tone === "bad" && "text-destructive")} title={value}>{value}</span>}
            {hint ? <span className="truncate text-xs text-muted-foreground" title={hint}>{hint}</span> : null}
        </div>
    );
}

/** The forecast as a line, scaled to its own range; zero is drawn when it falls inside. */
function ForecastLine({ days, label }: { days: InsightsView["forecast"]["days"]; label: string }) {
    if (days.length < 2) return null;
    const values = days.map((one) => one.balanceCents);
    const low = Math.min(...values, 0);
    const high = Math.max(...values, 0);
    const span = high - low || 1;
    const points = days.map((one, index) => `${(index / (days.length - 1)) * 100},${100 - ((one.balanceCents - low) / span) * 100}`).join(" ");
    const zero = 100 - ((0 - low) / span) * 100;
    return (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-32 w-full" role="img" aria-label={label}>
            {low < 0 ? <line x1="0" x2="100" y1={zero} y2={zero} className="stroke-destructive/50" strokeWidth="0.5" vectorEffect="non-scaling-stroke" /> : null}
            <polyline points={points} fill="none" className="stroke-primary" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </svg>
    );
}

export function InsightsScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const money = useMoney();
    const format = hostUi.displayFormat.useDisplayFormat();
    const read = useCallback(async () => (await unwrap(() => readInsightsAction(), t("errors.readFailed"))).insights, [t]);
    const insights = useFinanceRead<InsightsView>("insights", read);
    const data = insights.data;
    const scenario = useScenario(useContext(ShelfContext));
    const projected = data && scenario.enabled && scenario.entries.length ? withScenario(data.forecast, scenario.entries) : null;
    const m = (cents: number) => (data ? money(cents, data.currency) : "");
    const day = (iso: string) => format.date(`${iso}T12:00:00Z`);

    if (data === null && insights.error) return <ReadFailed message={insights.error} retry={insights.refresh} />;
    return (
        <section className="flex flex-col gap-4">
            <div className="flex justify-end">
                <ReportButton />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Tile label={t("insights.health")} value={data ? `${data.health.score} / 100` : null} hint={data ? t(`insights.status.${data.health.status}`) : undefined} tone={data && data.health.score < 50 ? "bad" : undefined} />
                <Tile label={t("insights.netWorth")} value={data ? m(data.netWorthCents) : null} hint={data && (data.owedCents || data.owedToYouCents) ? t("insights.netWorthHint", { owed: m(data.owedCents), owedToYou: m(data.owedToYouCents) }) : undefined} tone={data && data.netWorthCents < 0 ? "bad" : undefined} />
                <Tile label={t("insights.safeToSpend")} value={data ? m(data.safeToSpendCents) : null} hint={t("insights.safeToSpendHint")} tone={data && data.safeToSpendCents < 0 ? "bad" : undefined} />
                <Tile label={t("insights.monthEnd")} value={data ? m(data.forecast.monthEnd.balanceCents) : null} hint={data ? day(data.forecast.monthEnd.date) : undefined} tone={data && data.forecast.monthEnd.balanceCents < 0 ? "bad" : undefined} />
            </div>
            {data && data.otherCurrencies.length ? <p className="text-xs text-muted-foreground">{t("insights.otherCurrencies", { codes: data.otherCurrencies.join(", "), currency: data.currency })}</p> : null}
            {data === null ? (
                <RowsSkeleton rows={3} />
            ) : (
                <>
                    {data.health.alerts.length ? (
                        <ul className="flex flex-col gap-2">
                            {data.health.alerts.map((alert) => (
                                <li key={alert.type} className={cn("rounded-lg border px-3 py-2 text-sm", alert.severity === "critical" ? "border-destructive/50" : alert.severity === "warning" ? "border-amber-500/50" : "")}>
                                    {t(`insights.alert.${alert.type}` as never, {
                                        amount: alert.cents !== undefined ? m(alert.cents) : "",
                                        percent: alert.percent !== undefined ? Math.round(alert.percent) : 0,
                                        months: alert.months !== undefined ? format.number(alert.months, { maximumFractionDigits: 1 }) : "",
                                        date: alert.date ? day(alert.date) : ""
                                    })}
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    <div className="flex flex-col gap-2 rounded-lg border p-3">
                        <div className="flex flex-wrap items-baseline gap-2">
                            <h2 className="text-sm font-semibold">{t("insights.forecast")}</h2>
                            <span className="text-xs text-muted-foreground">{t("insights.lowest", { amount: m((projected ?? data.forecast).lowest.balanceCents), date: day((projected ?? data.forecast).lowest.date) })}</span>
                        </div>
                        <ForecastLine days={(projected ?? data.forecast).days} label={t("insights.forecast")} />
                    </div>
                    <ScenarioPanel entries={scenario.entries} enabled={scenario.enabled} currency={data.currency} endBalance={projected ? m(projected.end.balanceCents) : null} save={scenario.save} />
                    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                        <div className="flex flex-col gap-2">
                            <h2 className="text-sm font-semibold">{t("insights.factors")}</h2>
                            <ul className="flex flex-col divide-y rounded-lg border text-sm">
                                {data.health.factors.map((factor) => (
                                    <li key={factor.key} className="flex items-center gap-3 px-3 py-2">
                                        <span className="min-w-0 flex-1 truncate">{t(`insights.factor.${factor.key}` as never)}</span>
                                        <span className="tabular-nums text-muted-foreground">
                                            {factor.unit === "months" ? t("insights.months", { months: format.number(factor.value, { maximumFractionDigits: 1 }) }) : factor.unit === "percent" ? `${Math.round(factor.value)}%` : m(factor.value)}
                                        </span>
                                        <Badge variant={factor.status === "good" ? "success" : factor.status === "warning" ? "warning" : "danger"}>{Math.round(factor.score)}</Badge>
                                    </li>
                                ))}
                            </ul>
                        </div>
                        <div className="flex flex-col gap-2">
                            <h2 className="text-sm font-semibold">{t("insights.upcoming")}</h2>
                            {data.upcoming.length === 0 ? (
                                <p className="rounded-lg border px-3 py-2 text-sm text-muted-foreground">{t("insights.noUpcoming")}</p>
                            ) : (
                                <ul className="flex flex-col divide-y rounded-lg border text-sm">
                                    {data.upcoming.map((flow, index) => (
                                        <li key={`${flow.date}-${index}`} className="flex min-w-0 items-center gap-3 px-3 py-2">
                                            <span className="w-20 shrink-0 text-xs tabular-nums text-muted-foreground">{day(flow.date)}</span>
                                            <span className="min-w-0 flex-1 truncate" title={flow.label}>{flow.label}</span>
                                            <span className={cn("shrink-0 tabular-nums", flow.cents < 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400")}>{m(flow.cents)}</span>
                                            {manager ? <OccurrenceActions flow={flow} onChanged={insights.refresh} /> : null}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    </div>
                    {manager ? <SkippedList skipped={data.skipped} onChanged={insights.refresh} /> : null}
                    <PeriodChart />
                    <Calculators currency={data.currency} />
                    <p className="text-xs text-muted-foreground">{t("insights.averages", { income: m(data.avgMonthlyIncomeCents), expense: m(data.avgMonthlyExpenseCents) })}</p>
                </>
            )}
        </section>
    );
}
