"use client";

/**
 * One monitor: how it stands, its uptime, its response times, its outages and
 * the runs behind them, and for a heartbeat the address to call.
 */

import type { PlaceFigure } from "@/lib/monitors/remote";
import { isInternal } from "@/lib/monitors/kinds";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { MonitorDialog } from "./monitor-dialog";
import { certDaysLeft } from "@/lib/monitors/checks";
import { useAppUrl } from "@/components/app-url";
import { UPTIME_WINDOWS } from "@/lib/monitors/figures";
import type { MonitorRow } from "@/lib/monitors/views";
import { useLiveRead } from "@/components/use-live-resource";
import type { MonitorHistory } from "@/lib/monitors/history";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ArrowLeft, Pause, Pencil, Play, RefreshCw, Trash2 } from "lucide-react";
import { FAST_POLL_MS, POLL_MS, awaitingFirstRun } from "./monitors-view";
import { HeartbeatBar, MonitorDot, monitorState, monitorTitle } from "./monitor-state";
import {
    checkMonitorNowAction,
    deleteMonitorAction,
    monitorDetailAction,
    setMonitorEnabledAction
} from "./actions";
import {
    Button,
    ConfirmDeleteDialog,
    CopyButton,
    SegmentedControl,
    Skeleton,
    TimeSeriesChart,
    useToast
} from "@polaris/ui";

type Range = "24h" | "30d" | "90d";

interface Detail {
    readonly monitor: MonitorRow;
    readonly history: MonitorHistory;
    readonly manager: boolean;
    readonly places: readonly PlaceFigure[];
}

export function MonitorDetail({ id }: { id: string }) {
    const t = useTranslations("watch");
    const router = useRouter();
    const toast = useToast();
    const format = useDisplayFormat();
    const appUrl = useAppUrl();
    const [range, setRange] = useState<Range>("24h");
    const [running, setRunning] = useState(false);
    const [editing, setEditing] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [fast, setFast] = useState(false);

    const load = useCallback(async (): Promise<Detail> => {
        const answer = await monitorDetailAction({ id });
        if ("error" in answer) throw new Error(answer.error);
        return answer;
    }, [id]);
    const { data, error, refresh } = useLiveRead<Detail>({
        load,
        cacheKey: `watch:monitor:${id}`,
        // It carries the heartbeat address and request headers: kept in memory.
        persist: false,
        intervalMs: fast ? FAST_POLL_MS : POLL_MS
    });
    const waiting = data ? awaitingFirstRun(data.monitor) : false;
    useEffect(() => setFast(waiting), [waiting]);

    /** Runs a change, then reads the monitor again; a refusal is said aloud. */
    const act = (work: Promise<{ error?: string } | { done: true }>, after = () => refresh()) =>
        work.then((answer) => {
            if ("error" in answer && answer.error) {
                toast.show({ title: t("monitors.errors.saveFailed"), body: answer.error });
            } else {
                after();
            }
        });

    const back = (
        <Link
            href="/watch/monitors"
            className="inline-flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground"
        >
            <ArrowLeft className="size-3.5" aria-hidden /> {t("monitors.monitor.back")}
        </Link>
    );

    if (!data) {
        return (
            <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
                {back}
                {error ? (
                    <p className="text-sm text-muted-foreground">{error}</p>
                ) : (
                    <div className="flex flex-col gap-2" aria-busy>
                        <Skeleton className="h-16 w-full" />
                        <Skeleton className="h-40 w-full" />
                    </div>
                )}
            </div>
        );
    }

    const { monitor, history, manager, places } = data;
    const state = monitorState(monitor);
    const points = [...history.latency[range]];
    const timed = points.some((point) => point.v !== null);
    const pushUrl = monitor.pushToken ? `${appUrl}/api/status-push/${monitor.pushToken}` : null;
    const expires = monitor.certExpiresAt ? new Date(monitor.certExpiresAt) : null;
    const title = monitorTitle(monitor);
    const when = (at: string) => format.dateTime(at);
    const cause = (code: string | null) =>
        t(`monitors.checkError.${(code ?? "network") as "network"}`);

    return (
        <section className="mx-auto flex w-full max-w-4xl flex-col gap-5" aria-label={title}>
            {back}
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                    <h1 className="flex min-w-0 items-center gap-2 text-base font-semibold">
                        <MonitorDot monitor={monitor} />
                        <span className="min-w-0 truncate" title={title}>
                            {title}
                        </span>
                    </h1>
                    <p className="break-all text-xs text-muted-foreground">
                        {[
                            t(`monitors.check.kinds.${monitor.kind as "http"}`),
                            isInternal(monitor.kind) ? "" : monitor.target,
                            waiting
                                ? t("monitors.check.waiting")
                                : t(`monitors.state.${state}`),
                            state === "down" ? cause(monitor.lastError) : null,
                            monitor.lastCheckedAt ? when(monitor.lastCheckedAt) : null,
                            ...monitor.tags
                        ]
                            .filter(Boolean)
                            .join(" - ")}
                    </p>
                </div>
                {monitor.canEdit ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={running || !monitor.enabled}
                            onClick={() => {
                                setRunning(true);
                                void act(checkMonitorNowAction({ id })).finally(() =>
                                    setRunning(false)
                                );
                            }}
                        >
                            <RefreshCw
                                aria-hidden
                                className={running ? "animate-spin" : undefined}
                            />{" "}
                            {t("monitors.detail.checkNow")}
                        </Button>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                                void act(
                                    setMonitorEnabledAction({ id, enabled: !monitor.enabled })
                                )
                            }
                        >
                            {monitor.enabled ? <Pause aria-hidden /> : <Play aria-hidden />}{" "}
                            {t(monitor.enabled ? "monitors.detail.pause" : "monitors.detail.resume")}
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                            <Pencil aria-hidden /> {t("monitors.check.edit")}
                        </Button>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("monitors.check.delete")}
                            title={t("monitors.check.delete")}
                            onClick={() => setDeleting(true)}
                        >
                            <Trash2 aria-hidden />
                        </Button>
                    </div>
                ) : null}
            </div>
            <HeartbeatBar beats={monitor.beats} />

            {pushUrl ? (
                <div className="space-y-2 rounded-lg border border-border bg-card p-4">
                    <p className="text-sm font-medium">{t("monitors.detail.pushTitle")}</p>
                    <div className="flex min-w-0 items-center gap-2">
                        <code className="min-w-0 flex-1 break-all text-xs">{pushUrl}</code>
                        <CopyButton value={pushUrl} />
                    </div>
                    <p className="text-xs text-muted-foreground">{t("monitors.detail.pushHint")}</p>
                    <p className="text-xs text-muted-foreground">{t("monitors.detail.pushExample")}</p>
                    <code className="block break-all text-xs">{`&& curl -fsS ${pushUrl}`}</code>
                    <p className="text-xs text-muted-foreground">
                        {monitor.lastBeatAt
                            ? t("monitors.detail.lastBeat", { at: when(monitor.lastBeatAt) })
                            : t("monitors.detail.noBeat")}
                    </p>
                </div>
            ) : null}

            {expires ? (
                <p className="rounded-md border border-border bg-card px-3 py-2 text-xs">
                    {certDaysLeft(expires, new Date()) < 0
                        ? t("monitors.detail.certificateExpired", {
                              date: format.date(expires.toISOString())
                          })
                        : t("monitors.detail.certificate", {
                              date: format.date(expires.toISOString()),
                              days: certDaysLeft(expires, new Date()).toString()
                          })}
                </p>
            ) : null}

                    <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                        {UPTIME_WINDOWS.map((window) => (
                            <div
                                key={window}
                                className="min-w-0 rounded-lg border border-border bg-card p-3"
                            >
                                <dt className="text-xs text-muted-foreground">
                                    {t(`monitors.detail.uptime${window}`)}
                                </dt>
                                <dd className="text-lg font-semibold tabular-nums">
                                    {history.uptime[window] === null
                                        ? t("monitors.detail.noData")
                                        : `${history.uptime[window]}%`}
                                </dd>
                            </div>
                        ))}
                    </dl>

                    {monitor.kind === "push" ? null : (
                        <div className="space-y-2 rounded-lg border border-border bg-card p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-sm font-medium">{t("monitors.detail.responseTime")}</p>
                                <SegmentedControl<Range>
                                    size="sm"
                                    aria-label={t("monitors.detail.range")}
                                    value={range}
                                    onValueChange={setRange}
                                    options={(["24h", "30d", "90d"] as const).map((value) => ({
                                        value,
                                        label: t(`monitors.detail.range${value}`)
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
                                    {t("monitors.detail.noData")}
                                </p>
                            )}
                        </div>
                    )}

                    {places.length > 0 ? (
                        <div className="rounded-lg border border-border bg-card">
                            <p className="border-b border-border px-4 py-2.5 text-sm font-medium">
                                {t("monitors.check.from")}
                            </p>
                            <ul className="divide-y divide-border">
                                {places.map((place) => (
                                    <li
                                        key={place.place}
                                        className="flex flex-wrap items-center gap-x-3 px-4 py-2 text-sm"
                                    >
                                        <span
                                            className="min-w-0 flex-1 truncate"
                                            title={place.name}
                                        >
                                            {place.name || t("monitors.check.here")}
                                        </span>
                                        <span className={place.ok === false ? "text-danger" : ""}>
                                            {place.ok === null
                                                ? t("monitors.detail.noData")
                                                : place.lastLatencyMs === null
                                                  ? t("monitors.check.failed")
                                                  : `${place.lastLatencyMs} ms`}
                                        </span>
                                        {place.averageMs === null ? null : (
                                            <span className="text-xs text-muted-foreground">
                                                {t("monitors.check.average")}: {place.averageMs} ms
                                            </span>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ) : null}

                    <div className="rounded-lg border border-border bg-card">
                        <p className="border-b border-border px-4 py-2.5 text-sm font-medium">
                            {t("monitors.detail.outages")}
                        </p>
                        {history.outages.length === 0 ? (
                            <p className="px-4 py-3 text-xs text-muted-foreground">
                                {t("monitors.detail.noOutages")}
                            </p>
                        ) : (
                            <ul className="divide-y divide-border">
                                {history.outages.map((outage) => (
                                    <li
                                        key={outage.id}
                                        className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-xs"
                                    >
                                        <span className="min-w-0 flex-1 break-words">
                                            {cause(outage.error)}
                                        </span>
                                        <span className="text-muted-foreground">
                                            {when(outage.startedAt)}
                                            {" - "}
                                            {outage.endedAt
                                                ? when(outage.endedAt)
                                                : t("monitors.detail.ongoing")}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>

                    <div className="rounded-lg border border-border bg-card">
                        <p className="border-b border-border px-4 py-2.5 text-sm font-medium">
                            {t("monitors.detail.recent")}
                        </p>
                        {history.runs.length === 0 ? (
                            <p className="px-4 py-3 text-xs text-muted-foreground">
                                {t("monitors.detail.noRuns")}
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
                                            {run.ok ? t("monitors.detail.up") : t("monitors.detail.down")}
                                        </span>
                                        <span className="min-w-0 flex-1 break-words">
                                            {run.ok
                                                ? t("monitors.detail.answered")
                                                : cause(run.error)}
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

            {editing ? (
                <MonitorDialog
                    manager={manager}
                    monitor={monitor}
                    onClose={() => setEditing(false)}
                    onSaved={() => {
                        setEditing(false);
                        setFast(true);
                        refresh();
                    }}
                />
            ) : null}
            <ConfirmDeleteDialog
                open={deleting}
                onOpenChange={setDeleting}
                name={title}
                kind={t("monitors.detail.kind")}
                onConfirm={() =>
                    void act(deleteMonitorAction({ id }), () => router.push("/watch/monitors"))
                }
            />
        </section>
    );
}
