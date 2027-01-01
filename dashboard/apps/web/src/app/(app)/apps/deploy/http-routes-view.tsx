"use client";

/**
 * A service's traffic by address: how much each one is asked for, by how many,
 * how often it fails and how long it takes. Clicking one shows its requests.
 */

import { useCallback, useState } from "react";
import type { HttpRouteStats } from "@polaris/deploy";
import { RowSkeletons } from "@/components/row-skeletons";
import { useLiveRead } from "@/components/use-live-resource";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { cn, Input, SegmentedControl, Select, settingType } from "@polaris/ui";

const RANGES = ["1h", "6h", "1d", "7d"] as const;
type Range = (typeof RANGES)[number];
const SORTS = ["requests", "p95", "failed"] as const;
type Sort = (typeof SORTS)[number];

/** Milliseconds as they are read: 84 ms, 1.2 s. */
function took(ms: number | null): string {
    if (ms === null) return "-";
    return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

const failedShare = (route: HttpRouteStats) => route.failed / route.requests;

export function HttpRoutesView({
    appId,
    onPick
}: {
    appId: string;
    /** Show the requests of one of them. */
    onPick: (method: string, route: string) => void;
}) {
    const t = useTranslations("deployService");
    const locale = useLocale();
    const amount = (value: number) => value.toLocaleString(locale);
    const [range, setRange] = useState<Range>("1d");
    const [sort, setSort] = useState<Sort>("requests");
    const [search, setSearch] = useState("");
    const load = useCallback(async () => {
        const response = await fetch(`/api/deploy/apps/${appId}/http-routes?range=${range}`, {
            cache: "no-store"
        });
        if (!response.ok) throw new Error(String(response.status));
        return ((await response.json()) as { routes: HttpRouteStats[] }).routes;
    }, [appId, range]);
    const { data, error } = useLiveRead({
        load,
        cacheKey: `deploy.httpRoutes.${appId}.${range}`
    });

    const wanted = search.trim().toLowerCase();
    const shown = (data ?? [])
        .filter((one) => `${one.method} ${one.route}`.toLowerCase().includes(wanted))
        .sort((a, b) =>
            sort === "requests"
                ? b.requests - a.requests
                : sort === "p95"
                  ? (b.p95 ?? -1) - (a.p95 ?? -1)
                  : failedShare(b) - failedShare(a) || b.requests - a.requests
        );
    const cell = "px-3 py-2 text-end font-mono tabular-nums whitespace-nowrap";
    const head = "px-3 py-2 text-end font-medium whitespace-nowrap";

    return (
        <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                <Input
                    className="min-w-0 flex-[1_1_12rem] text-xs"
                    value={search}
                    placeholder={t("httpRoutes.search")}
                    aria-label={t("httpRoutes.search")}
                    onChange={(event) => setSearch(event.target.value)}
                />
                <Select
                    value={sort}
                    onValueChange={(value) => setSort(value as Sort)}
                    options={SORTS.map((value) => ({
                        value,
                        label: t(`httpRoutes.sorts.${value}`)
                    }))}
                    className="h-8 w-44"
                    aria-label={t("httpRoutes.sort")}
                />
                <SegmentedControl
                    size="sm"
                    value={range}
                    onValueChange={setRange}
                    options={RANGES.map((value) => ({
                        value,
                        label: t(`httpRoutes.ranges.${value}`)
                    }))}
                    aria-label={t("httpRoutes.range")}
                />
            </div>
            {error && !data ? (
                <p className={settingType.error}>{t("http.unreadable")}</p>
            ) : !data ? (
                <div className="overflow-hidden rounded-md border border-border/60">
                    <RowSkeletons count={5} />
                </div>
            ) : shown.length === 0 ? (
                <p className={cn(settingType.body, "py-10 text-center text-muted-foreground")}>
                    {wanted ? t("httpRoutes.noMatch") : t("httpRoutes.empty")}
                </p>
            ) : (
                <div className="overflow-x-auto rounded-md border border-border/60">
                    <table className="w-full min-w-[44rem] text-xs">
                        <thead className="border-b border-border/60 text-muted-foreground">
                            <tr>
                                <th className="px-3 py-2 text-start font-medium">
                                    {t("httpRoutes.route")}
                                </th>
                                <th className={head}>{t("httpRoutes.requests")}</th>
                                <th className={head}>{t("httpRoutes.callers")}</th>
                                <th className={head}>{t("httpRoutes.failed")}</th>
                                <th className={head}>{t("httpRoutes.refused")}</th>
                                <th className={head} title={t("httpRoutes.p50Hint")}>
                                    p50
                                </th>
                                <th className={head} title={t("httpRoutes.p95Hint")}>
                                    p95
                                </th>
                                <th className={head} title={t("httpRoutes.p99Hint")}>
                                    p99
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((one) => (
                                <tr
                                    key={`${one.method} ${one.route}`}
                                    className="border-b border-border/40 last:border-0 hover:bg-card-hover"
                                >
                                    <td className="max-w-80 px-3 py-2">
                                        <button
                                            type="button"
                                            className="flex w-full min-w-0 items-baseline gap-2 text-start font-mono"
                                            title={`${one.method} ${one.route}`}
                                            onClick={() => onPick(one.method, one.route)}
                                        >
                                            <span className="shrink-0 text-muted-foreground">
                                                {one.method}
                                            </span>
                                            <span className="min-w-0 truncate" title={one.route}>{one.route}</span>
                                        </button>
                                    </td>
                                    <td className={cell}>{amount(one.requests)}</td>
                                    <td className={cell}>{amount(one.callers)}</td>
                                    <td className={cn(cell, one.failed > 0 && "text-danger-ink")}>
                                        {amount(one.failed)}
                                    </td>
                                    <td className={cell}>{amount(one.refused)}</td>
                                    <td className={cell}>{took(one.p50)}</td>
                                    <td className={cell}>{took(one.p95)}</td>
                                    <td className={cell}>{took(one.p99)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            <p className={settingType.hint}>{t("httpRoutes.note")}</p>
        </div>
    );
}
