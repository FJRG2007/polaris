"use client";

/** What a monitor's screen adds to its figures: where it answers from, the
 *  service deployed behind it, and the runs a watched job reported. */

import { monitorState } from "./monitor-state";
import type { MonitorView } from "@/lib/monitors/views";
import type { PlaceResult } from "@/lib/monitors/vantage";
import type { CheckinRun } from "@/lib/monitors/checkin-runs";
import type { DeployedState } from "@/lib/monitors/deployed-state";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** What each place it is checked from said on the last run. */
export function Places({ places }: { places: readonly PlaceResult[] }) {
    const t = useTranslations("watch");
    return (
        <div className="rounded-lg border border-border bg-card">
            <p className="border-b border-border px-4 py-2.5 text-sm font-medium">
                {t("monitors.detail.places")}
            </p>
            <ul className="divide-y divide-border">
                {places.map((place) => {
                    const name = place.id ? place.name : t("monitors.detail.here");
                    return (
                        <li key={place.id} className="flex items-center gap-3 px-4 py-2 text-xs">
                            <span className="min-w-0 flex-1 truncate" title={name}>
                                {name}
                            </span>
                            {place.latencyMs === null ? null : (
                                <span className="tabular-nums text-muted-foreground">
                                    {place.latencyMs} ms
                                </span>
                            )}
                            <span
                                className={
                                    place.ok === null
                                        ? "text-muted-foreground"
                                        : place.ok
                                          ? "text-success"
                                          : "text-danger"
                                }
                            >
                                {place.ok === null
                                    ? t("monitors.detail.placeUnknown")
                                    : place.ok
                                      ? t("monitors.detail.answering")
                                      : t(`monitors.checkError.${(place.error ?? "network") as "network"}`)}
                            </span>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

/** Two separate facts for a service deployed here: it runs, and its address answers. */
export function DeployedFacts({
    monitor,
    deployed
}: {
    monitor: MonitorView;
    deployed: DeployedState;
}) {
    const t = useTranslations("watch");
    const state = monitorState(monitor);
    const fact = (label: string, tone: string, value: string, hint: string) => (
        <div className="min-w-0 rounded-lg border border-border bg-card p-3">
            <dt className="truncate text-xs text-muted-foreground" title={label}>
                {label}
            </dt>
            <dd className={`text-sm font-semibold ${tone}`}>{value}</dd>
            <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
    );
    return (
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {fact(
                t("monitors.detail.service", { name: deployed.service }),
                deployed.state === "running"
                    ? "text-success"
                    : deployed.state === "crashed" || deployed.state === "failed"
                      ? "text-danger"
                      : "text-muted-foreground",
                t(`monitors.detail.runState.${deployed.state}`),
                t("monitors.detail.serviceHint")
            )}
            {fact(
                t("monitors.detail.address"),
                state === "up"
                    ? "text-success"
                    : state === "down"
                      ? "text-danger"
                      : "text-muted-foreground",
                t(
                    state === "up"
                        ? "monitors.detail.answering"
                        : state === "down"
                          ? "monitors.detail.notAnswering"
                          : "monitors.check.waiting"
                ),
                t(deployed.local ? "monitors.detail.fromServerLocal" : "monitors.detail.fromServer")
            )}
        </dl>
    );
}

const RUN_TONE: Record<string, string> = {
    ok: "text-success",
    failed: "text-danger",
    missed: "text-danger",
    unfinished: "text-danger",
    running: "text-muted-foreground"
};

/** What the job itself reported, one line a run. */
export function JobRuns({
    runs,
    when
}: {
    runs: readonly CheckinRun[];
    when: (at: string) => string;
}) {
    const t = useTranslations("watch");
    return (
        <div className="rounded-lg border border-border bg-card">
            <p className="border-b border-border px-4 py-2.5 text-sm font-medium">
                {t("monitors.detail.runs")}
            </p>
            {runs.length === 0 ? (
                <p className="px-4 py-3 text-xs text-muted-foreground">{t("monitors.detail.noBeat")}</p>
            ) : (
                <ul className="divide-y divide-border">
                    {runs.map((run) => (
                        <li
                            key={run.id}
                            className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-xs"
                        >
                            <span className={RUN_TONE[run.outcome] ?? "text-muted-foreground"}>
                                {t(`monitors.detail.run.${run.outcome as "ok"}`)}
                            </span>
                            {run.late ? (
                                <span className="text-warning">{t("monitors.detail.run.late")}</span>
                            ) : null}
                            <span className="min-w-0 flex-1" />
                            {run.durationMs === null ? null : (
                                <span className="tabular-nums">{duration(run.durationMs)}</span>
                            )}
                            <span className="text-muted-foreground">{when(run.at)}</span>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

/** "850 ms", "42 s", "3 min 5 s", "2 h 10 min". */
function duration(ms: number): string {
    if (ms < 1000) return `${ms} ms`;
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds} s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
    return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
}
