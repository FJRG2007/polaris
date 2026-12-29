"use client";

/**
 * One monitor: how it stands, its uptime, its response times, the runs behind
 * them, its certificate, and for a heartbeat the address to call.
 */

import Link from "next/link";
import { certDaysLeft } from "../model/checks";
import type { CheckView } from "../lib/manage";
import { hostUi } from "@polaris/app-host/client";
import { UPTIME_WINDOWS } from "../model/history";
import type { MonitorHistory } from "../lib/monitors";
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { MonitorDot, errorWords, monitorLine } from "./monitor-line";
import { checkNowAction, monitorHistoryAction } from "../actions/manage";
import { readCache, unwrap, useStatusLocale, useStatusT, writeCache } from "./i18n";
import {
    Button,
    CopyButton,
    SegmentedControl,
    Skeleton,
    TimeSeriesChart,
    pollWhileVisible,
    useToast
} from "@polaris/ui";

type Range = "24h" | "30d" | "90d";

const REFRESH_MS = 30_000;

export function MonitorDetail({
    pageId,
    check,
    serviceName,
    onEdit,
    onDelete,
    onChanged
}: {
    pageId: string;
    check: CheckView;
    serviceName: string;
    onEdit: () => void;
    onDelete: () => void;
    onChanged: () => void;
}) {
    const t = useStatusT();
    const locale = useStatusLocale();
    const toast = useToast();
    const appUrl = hostUi.appUrl.useAppUrl();
    const [history, setHistory] = useState<MonitorHistory | null>(() =>
        readCache(`monitor:${check.id}`)
    );
    const [failed, setFailed] = useState<string | null>(null);
    const [range, setRange] = useState<Range>("24h");
    const [running, setRunning] = useState(false);

    const load = useCallback(() => {
        unwrap(() => monitorHistoryAction({ id: check.id }), t("errors.generic"))
            .then((answer) => {
                setHistory(answer.history);
                setFailed(null);
                writeCache(`monitor:${check.id}`, answer.history);
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [check.id, t]);
    useEffect(() => {
        load();
        return pollWhileVisible(load, REFRESH_MS);
    }, [load, check.lastCheckedAt]);

    const checkNow = () => {
        setRunning(true);
        unwrap(() => checkNowAction({ id: check.id }), t("errors.generic"))
            .then(() => {
                onChanged();
                load();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setRunning(false));
    };

    const points = history ? [...history.latency[range]] : [];
    const timed = points.some((point) => point.v !== null);
    const pushUrl = check.pushToken ? `${appUrl}/api/status-push/${check.pushToken}` : null;
    const expires = check.certExpiresAt ? new Date(check.certExpiresAt) : null;
    const title = check.target
        ? `${check.target}${check.port ? `:${check.port}` : ""}`
        : serviceName;
    const when = (at: string) =>
        new Date(at).toLocaleString(locale, { dateStyle: "short", timeStyle: "medium" });

    return (
        <section className="space-y-5" aria-label={title}>
            <Link
                href={`/status-pages/${pageId}/monitors`}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
                <ArrowLeft className="size-3.5" aria-hidden /> {t("monitor.back")}
            </Link>
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                    <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold">
                        <MonitorDot check={check} />
                        <span className="min-w-0 truncate" title={title}>
                            {title}
                        </span>
                    </h2>
                    <p className="text-xs text-muted-foreground">
                        {serviceName} - {t(`check.kinds.${check.kind as "http"}`)} -{" "}
                        {monitorLine(check, t, locale)}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Button variant="outline" size="sm" onClick={checkNow} disabled={running}>
                        <RefreshCw aria-hidden className={running ? "animate-spin" : undefined} />{" "}
                        {t("detail.checkNow")}
                    </Button>
                    <Button variant="outline" size="sm" onClick={onEdit}>
                        <Pencil aria-hidden /> {t("check.edit")}
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t("check.delete")}
                        title={t("check.delete")}
                        onClick={onDelete}
                    >
                        <Trash2 aria-hidden />
                    </Button>
                </div>
            </div>

            {pushUrl ? (
                <div className="space-y-2 rounded-lg border border-border bg-card p-4">
                    <p className="text-sm font-medium">{t("detail.pushTitle")}</p>
                    <div className="flex min-w-0 items-center gap-2">
                        <code className="min-w-0 flex-1 break-all text-xs">{pushUrl}</code>
                        <CopyButton value={pushUrl} />
                    </div>
                    <p className="text-xs text-muted-foreground">{t("detail.pushHint")}</p>
                    <p className="text-xs text-muted-foreground">{t("detail.pushExample")}</p>
                    <code className="block break-all text-xs">{`&& curl -fsS ${pushUrl}`}</code>
                    <p className="text-xs text-muted-foreground">
                        {check.lastBeatAt
                            ? t("detail.lastBeat", { at: when(check.lastBeatAt) })
                            : t("detail.noBeat")}
                    </p>
                </div>
            ) : null}

            {expires ? (
                <p className="rounded-md border border-border bg-card px-3 py-2 text-xs">
                    {certDaysLeft(expires, new Date()) < 0
                        ? t("detail.certificateExpired", {
                              date: expires.toLocaleDateString(locale, { dateStyle: "medium" })
                          })
                        : t("detail.certificate", {
                              date: expires.toLocaleDateString(locale, { dateStyle: "medium" }),
                              days: certDaysLeft(expires, new Date()).toString()
                          })}
                </p>
            ) : null}

            {failed && !history ? (
                <div className="space-y-2">
                    <p className="text-sm text-muted-foreground">{failed}</p>
                    <Button variant="outline" size="sm" onClick={load}>
                        {t("actions.retry")}
                    </Button>
                </div>
            ) : history === null ? (
                <div className="space-y-2" aria-busy>
                    <Skeleton className="h-16 w-full" />
                    <Skeleton className="h-40 w-full" />
                </div>
            ) : (
                <>
                    <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                        {UPTIME_WINDOWS.map((window) => (
                            <div
                                key={window}
                                className="min-w-0 rounded-lg border border-border bg-card p-3"
                            >
                                <dt className="text-xs text-muted-foreground">
                                    {t(`detail.uptime${window}`)}
                                </dt>
                                <dd className="text-lg font-semibold tabular-nums">
                                    {history.uptime[window] === null
                                        ? t("public.noData")
                                        : `${history.uptime[window]}%`}
                                </dd>
                            </div>
                        ))}
                    </dl>

                    {check.kind === "push" ? null : (
                        <div className="space-y-2 rounded-lg border border-border bg-card p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-sm font-medium">{t("detail.responseTime")}</p>
                                <SegmentedControl<Range>
                                    size="sm"
                                    aria-label={t("detail.range")}
                                    value={range}
                                    onValueChange={setRange}
                                    options={(["24h", "30d", "90d"] as const).map((value) => ({
                                        value,
                                        label: t(`detail.range${value}`)
                                    }))}
                                />
                            </div>
                            {timed ? (
                                <TimeSeriesChart
                                    points={points}
                                    from={points[0]!.t}
                                    to={points[points.length - 1]!.t}
                                    summary="avg"
                                    format={(value) => `${Math.round(value)} ms`}
                                />
                            ) : (
                                <p className="text-xs text-muted-foreground">
                                    {t("public.noData")}
                                </p>
                            )}
                        </div>
                    )}

                    <div className="rounded-lg border border-border bg-card">
                        <p className="border-b border-border px-4 py-2.5 text-sm font-medium">
                            {t("detail.recent")}
                        </p>
                        {history.runs.length === 0 ? (
                            <p className="px-4 py-3 text-xs text-muted-foreground">
                                {t("detail.noRuns")}
                            </p>
                        ) : (
                            <ul className="divide-y divide-border">
                                {history.runs.map((run) => (
                                    <li
                                        key={run.at}
                                        className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-xs"
                                    >
                                        <span
                                            className={run.ok ? "text-success" : "text-danger"}
                                        >
                                            {run.ok ? t("detail.up") : t("detail.down")}
                                        </span>
                                        <span className="min-w-0 flex-1 break-words">
                                            {run.ok
                                                ? t("detail.answered")
                                                : errorWords(run.error, t)}
                                        </span>
                                        {run.latencyMs === null ? null : (
                                            <span className="tabular-nums">{run.latencyMs} ms</span>
                                        )}
                                        <span className="text-muted-foreground">
                                            {when(run.at)}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>
                </>
            )}
        </section>
    );
}
