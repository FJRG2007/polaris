"use client";

/**
 * Router > Connectivity, each internet line of each router: whether it is up,
 * how much of the time it was, and when it was down. One line can be down while
 * another keeps everything online, which the record of Polaris's own connection
 * below never shows.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { routerPath } from "../equipment/sections";
import { useDisplayFormat } from "@/components/display-format";
import { useLiveResource } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DishWords } from "../dish-words";
import type { LineHistory, RouterLineHistory } from "@/lib/router/alerts/line-report";

/** The pass that watches the lines runs once a minute. */
const POLL_MS = 30_000;
const PERIODS = ["day", "week", "month"] as const;
const TONES = { up: "success", down: "danger", unknown: "neutral" } as const;

export function LineHistorySection() {
    const t = useTranslations("router");
    const { data, error, stale } = useLiveResource<RouterLineHistory[]>({
        url: "/api/router/connectivity/lines",
        cacheKey: "router.connectivity.lines",
        intervalMs: POLL_MS,
        select: (body) => (body as { routers: RouterLineHistory[] }).routers
    });

    return (
        <section className="flex min-w-0 flex-col gap-3" aria-labelledby="router-lines">
            <div>
                <h2 id="router-lines" className="text-lg font-semibold">
                    {t("lineHistory.title")}
                </h2>
                <p className="text-sm text-muted-foreground">{t("lineHistory.description")}</p>
            </div>
            {data && (stale || error) ? (
                <p role="status" className="text-sm text-warning">
                    {t("lineHistory.stale")}
                </p>
            ) : null}
            {error && !data ? (
                <p role="alert" className="text-sm text-danger">
                    {t("lineHistory.loadFailed")}
                </p>
            ) : !data ? (
                <ui.Skeleton className="h-32 w-full" />
            ) : data.every((router) => router.lines.length === 0) ? (
                <ui.EmptyState
                    title={t("lineHistory.emptyTitle")}
                    description={t("lineHistory.emptyBody")}
                    action={
                        <ui.Button asChild variant="outline" size="sm">
                            <Link href="/router/equipment">{t("lineHistory.openEquipment")}</Link>
                        </ui.Button>
                    }
                />
            ) : (
                data
                    .filter((router) => router.lines.length > 0)
                    .map((router) => (
                        <div key={router.id} className="flex min-w-0 flex-col gap-2">
                            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                                <Link
                                    href={routerPath(router.id, "internet")}
                                    className="min-w-0 truncate text-sm font-medium hover:underline"
                                    title={router.name}
                                >
                                    {router.name}
                                </Link>
                                {router.answering ? null : (
                                    <span className="text-xs text-warning">
                                        {t("lineHistory.notAnswering")}
                                    </span>
                                )}
                            </div>
                            <div className="grid min-w-0 gap-3 md:grid-cols-2">
                                {router.lines.map((line) => (
                                    <LineCard key={line.port} line={line} />
                                ))}
                            </div>
                        </div>
                    ))
            )}
            <p className="text-xs text-muted-foreground">{t("lineHistory.notPerLine")}</p>
        </section>
    );
}

function LineCard({ line }: { line: LineHistory }) {
    const t = useTranslations("router");
    const format = useDisplayFormat();

    const share = (value: number | null) =>
        value === null
            ? t("lineHistory.noData")
            : // Floored: a line that dropped never reads as 100%.
              `${format.number(Math.floor(value * 10_000) / 100, { maximumFractionDigits: 2 })}%`;

    const lasted = (from: number, to: number | null) => {
        const minutes = Math.max(1, Math.round(((to ?? Date.now()) - from) / 60_000));
        if (minutes < 60) return t("lineHistory.minutes", { value: minutes });
        const hours = Math.floor(minutes / 60);
        return t("lineHistory.hours", { hours, minutes: minutes % 60 });
    };

    return (
        <ui.Card className="min-w-0">
            <ui.CardBody className="flex min-w-0 flex-col gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h3 className="min-w-0 truncate text-sm font-medium" title={line.name}>
                        {line.name}
                    </h3>
                    {line.starlink && !/starlink/i.test(line.name) ? (
                        <ui.Badge variant="neutral">{t("equipment.starlinkName")}</ui.Badge>
                    ) : null}
                    {line.name === line.port ? null : (
                        <span className="font-mono text-xs text-muted-foreground">{line.port}</span>
                    )}
                    <ui.Badge className="ms-auto" variant={TONES[line.state]}>
                        {t(`lineHistory.states.${line.state}`)}
                    </ui.Badge>
                </div>
                {line.address ? (
                    <p className="min-w-0 break-words text-xs text-muted-foreground">
                        {t("lineHistory.address")} <span className="font-mono">{line.address}</span>
                    </p>
                ) : null}
                <dl className="grid grid-cols-3 gap-2">
                    {PERIODS.map((period) => (
                        <div key={period} className="min-w-0">
                            <dt className="text-xs text-muted-foreground">
                                {t(`lineHistory.periods.${period}`)}
                            </dt>
                            <dd className="text-sm font-medium tabular-nums">
                                {share(line.uptime[period])}
                            </dd>
                        </div>
                    ))}
                </dl>
                {line.watchedFrom === null ? null : (
                    <p className="text-xs text-muted-foreground">
                        {t("lineHistory.since", { date: format.dateTime(line.watchedFrom) })}
                    </p>
                )}
                {line.outages.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{t("lineHistory.noOutages")}</p>
                ) : (
                    <ul className="flex max-h-48 min-w-0 flex-col gap-1 overflow-y-auto overscroll-contain text-xs">
                        {line.outages.map((one) => (
                            <li key={one.from} className="flex min-w-0 flex-wrap justify-between gap-x-3">
                                <span className="min-w-0 break-words text-muted-foreground">
                                    {one.to === null
                                        ? t("lineHistory.ongoing", {
                                              from: format.dateTime(one.from)
                                          })
                                        : t("lineHistory.outage", {
                                              from: format.dateTime(one.from),
                                              to: format.dateTime(one.to)
                                          })}
                                </span>
                                <span className="shrink-0 tabular-nums">
                                    {lasted(one.from, one.to)}
                                </span>
                                <DishWords label={one.dish} />
                            </li>
                        ))}
                        {line.more > 0 ? (
                            <li className="text-muted-foreground">
                                {t("lineHistory.more", { count: line.more })}
                            </li>
                        ) : null}
                    </ul>
                )}
            </ui.CardBody>
        </ui.Card>
    );
}
