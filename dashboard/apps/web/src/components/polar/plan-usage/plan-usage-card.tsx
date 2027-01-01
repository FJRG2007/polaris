"use client";

/**
 * Every linked account and its windows, one card each, for the usage and
 * providers pages. With `history`, each card also plots how full its windows
 * have been.
 */

import Link from "next/link";
import { RotateCw } from "lucide-react";
import { usePlanUsage } from "./use-plan-usage";
import * as shape from "@/lib/polar/plan-usage/shape";
import { settingsSection } from "@/lib/polar/settings-path";
import { PlanAccountMeters, windowName } from "./plan-account";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { Button, TimeSeriesChart, Skeleton, cn, settingType } from "@polaris/ui";

/** The chart's series, the plan's own windows first, three at most. */
function WindowHistory({ account }: { account: shape.PlanAccountUsage }) {
    const t = useTranslations("polar");
    const locale = useLocale();
    const windows = account.reading.windows.slice(0, 3);
    if (account.history.length < 2 || windows.length === 0) return null;
    return (
        <details className="min-w-0">
            <summary className={cn(settingType.hint, "cursor-pointer select-none")}>
                {t("planUsage.history")}
            </summary>
            {/* One plot per window: each names itself, so none needs a legend. */}
            <div className="flex flex-col gap-2 pt-2">
                {windows.map((window) => {
                    const key = shape.windowKey(window);
                    return (
                        <TimeSeriesChart
                            key={key}
                            label={windowName(t, window)}
                            height={56}
                            max={100}
                            from={account.history[0]!.at}
                            to={account.history[account.history.length - 1]!.at}
                            points={account.history.map((sample) => ({
                                t: sample.at,
                                v: sample.used[key] ?? null
                            }))}
                            format={(value) => `${Math.round(value)}%`}
                            formatTime={(at) =>
                                new Intl.DateTimeFormat(locale, {
                                    month: "short",
                                    day: "numeric",
                                    hour: "numeric"
                                }).format(at)
                            }
                        />
                    );
                })}
            </div>
        </details>
    );
}

export function PlanUsageCards({
    history = false,
    linkToUsage = false,
    onlyWithAccounts = false
}: {
    history?: boolean;
    linkToUsage?: boolean;
    /** Draws nothing until there is a plan account to show. */
    onlyWithAccounts?: boolean;
}) {
    const t = useTranslations("polar");
    const { accounts, failed, refreshing, refresh, reload } = usePlanUsage();
    if (onlyWithAccounts && !accounts?.length) return null;
    // Nothing linked is one line, not a section with a tall empty box.
    if (accounts?.length === 0)
        return (
            <section className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
                <p className="min-w-0 text-sm">
                    <span className="font-medium text-foreground">{t("planUsage.title")}</span>
                    <span className="ms-2 text-muted-foreground">{t("planUsage.empty")}</span>
                </p>
                <Button asChild size="sm" variant="outline">
                    <Link href={settingsSection("providers")}>{t("planUsage.connect")}</Link>
                </Button>
            </section>
        );
    return (
        <section className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <h2 className="text-sm font-medium text-foreground">{t("planUsage.title")}</h2>
                    <p className={settingType.hint}>{t("planUsage.intro")}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                    {linkToUsage ? (
                        <Link
                            href={settingsSection("usage")}
                            className={cn(settingType.hint, "underline")}
                        >
                            {t("planUsage.details")}
                        </Link>
                    ) : null}
                    <Button size="sm" variant="outline" disabled={refreshing} onClick={refresh}>
                        <RotateCw
                            className={cn(
                                "size-3.5 shrink-0",
                                refreshing && "animate-spin motion-reduce:animate-none"
                            )}
                        />
                        {t("planUsage.refresh")}
                    </Button>
                </div>
            </div>
            {accounts === null ? (
                failed ? (
                    <p
                        role="alert"
                        className={cn(
                            settingType.body,
                            "rounded-md border border-border px-4 py-6 text-center"
                        )}
                    >
                        {t("planUsage.status.failed")}
                    </p>
                ) : (
                    <div className="grid gap-3 sm:grid-cols-2" aria-busy="true">
                        <Skeleton className="h-28 rounded-md" />
                        <Skeleton className="h-28 rounded-md" />
                    </div>
                )
            ) : (
                <div className="grid min-w-0 items-start gap-3 sm:grid-cols-2">
                    {accounts.map((account) => (
                        <div
                            key={account.id}
                            className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3"
                        >
                            <PlanAccountMeters account={account} onChanged={reload} />
                            {history ? <WindowHistory account={account} /> : null}
                        </div>
                    ))}
                </div>
            )}
        </section>
    );
}
