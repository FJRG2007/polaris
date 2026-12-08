"use client";

/**
 * The line's speed: the latest download, upload and latency against what the
 * line usually gives, the history behind that baseline, and a Test now button.
 *
 * Its own card and its own read (`/api/watch/connectivity/speed`), so the rest
 * of the page paints without waiting on it. Administrators only: a test spends
 * the line's data, and the route refuses anyone else.
 */

import { Gauge } from "lucide-react";
import { useState, useTransition } from "react";
import { runSpeedTestAction } from "./actions";
import { RelativeTime } from "@/components/relative-time";
import { useDisplayFormat } from "@/components/display-format";
import { useLiveResource } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { SpeedReport, SpeedRow } from "@/lib/connectivity/speed-service";
import { BASELINE_MIN_TESTS, bloatOf, budgetBytes, type Band, type SpeedSignal } from "@/lib/connectivity/speed-tests";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Skeleton,
    TimeSeriesChart
} from "@polaris/ui";

/** Tests run a few times a day; a minute is plenty to pick up a new one. */
const POLL_MS = 60_000;
const MB = 1_000_000;
/** A history of one test still gets an hour of axis to sit on. */
const MIN_SPAN_MS = 60 * 60 * 1000;

const VALUE_OF: Record<SpeedSignal, (row: SpeedRow) => number | null> = {
    down: (row) => row.downMbps,
    up: (row) => row.upMbps,
    latency: (row) => row.idleLatencyMs,
    bufferbloat: (row) => bloatOf(row)
};

function isSpeedReport(body: unknown): body is SpeedReport {
    if (typeof body !== "object" || body === null) return false;
    const value = body as Partial<SpeedReport>;
    return (
        typeof value.baseline === "object" &&
        value.baseline !== null &&
        typeof value.settings === "object" &&
        value.settings !== null &&
        Array.isArray(value.history) &&
        Array.isArray(value.degraded)
    );
}

export function SpeedTests() {
    const t = useTranslations("watch");
    const format = useDisplayFormat();
    const [pending, startTransition] = useTransition();
    const [message, setMessage] = useState<{ text: string; tone: "info" | "danger" } | null>(null);
    const { data, loading, error, refresh } = useLiveResource<SpeedReport | null>({
        url: "/api/watch/connectivity/speed",
        cacheKey: "watch.connectivity.speed",
        intervalMs: POLL_MS,
        select: (body) => (isSpeedReport(body) ? body : null)
    });
    // A server from before speed tests answers without these fields; that reads
    // as no tests yet rather than as a crash.
    const report = isSpeedReport(data) ? data : null;

    const mbps = (value: number) =>
        t("connectivity.speed.mbps", {
            value: format.number(value, { maximumFractionDigits: value < 10 ? 1 : 0 })
        });
    const ms = (value: number) =>
        t("connectivity.line.ms", { value: format.number(value, { maximumFractionDigits: 0 }) });
    const unitOf = (signal: SpeedSignal) => (signal === "down" || signal === "up" ? mbps : ms);

    const run = () => {
        if (pending) return;
        setMessage(null);
        startTransition(async () => {
            const outcome = await runSpeedTestAction();
            refresh();
            if ("error" in outcome) return setMessage({ text: outcome.error, tone: "danger" });
            if (outcome.ok) return setMessage({ text: t("connectivity.speed.outcome.done"), tone: "info" });
            const text =
                outcome.reason === "limited"
                    ? t("connectivity.speed.outcome.limited", {
                          minutes: Math.max(1, Math.ceil(outcome.retryAfterMs / 60_000))
                      })
                    : t(`connectivity.speed.outcome.${outcome.reason}`);
            setMessage({ text, tone: "danger" });
        });
    };

    const history = report?.history ?? [];
    const from = history[0]?.at ?? 0;
    const to = Math.max(history.at(-1)?.at ?? 0, from + MIN_SPAN_MS);
    const series = (signal: SpeedSignal) =>
        history.map((row) => ({ t: row.at, v: row.ok ? VALUE_OF[signal](row) : null }));
    const learning = report !== null && report.baseline.tests < BASELINE_MIN_TESTS;

    return (
        <Card>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                    <CardTitle>{t("connectivity.speed.title")}</CardTitle>
                    <p className="text-xs text-muted-foreground">{t("connectivity.speed.description")}</p>
                </div>
                <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" onClick={run} aria-disabled={pending}>
                        <Gauge className="size-4 shrink-0" aria-hidden />
                        {pending ? t("connectivity.speed.testing") : t("connectivity.speed.testNow")}
                    </Button>
                </div>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                {message ? (
                    <p
                        role="status"
                        className={message.tone === "danger" ? "text-sm text-danger" : "text-sm text-muted-foreground"}
                    >
                        {message.text}
                    </p>
                ) : null}

                {error && !report ? (
                    <p className="text-sm text-danger">{t("connectivity.speed.error")}</p>
                ) : loading && !report ? (
                    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                        {[0, 1, 2, 3].map((index) => (
                            <Skeleton key={index} className="h-[92px] w-full" />
                        ))}
                    </div>
                ) : report && history.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("connectivity.speed.empty")}</p>
                ) : report ? (
                    <>
                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                            {(["down", "up", "latency", "bufferbloat"] as const).map((signal) => (
                                <SpeedTile
                                    key={signal}
                                    label={t(`connectivity.speed.signals.${signal}`)}
                                    value={report.latest?.ok ? VALUE_OF[signal](report.latest) : null}
                                    band={report.baseline[signal]}
                                    learning={learning ? report.baseline.tests : null}
                                    degraded={report.degraded.includes(signal)}
                                    format={unitOf(signal)}
                                />
                            ))}
                        </div>
                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                            {(["down", "up", "latency"] as const).map((signal) => (
                                <TimeSeriesChart
                                    key={signal}
                                    label={t(`connectivity.speed.signals.${signal}`)}
                                    points={series(signal)}
                                    from={from}
                                    to={to}
                                    tone={signal === "latency" ? undefined : "success"}
                                    format={unitOf(signal)}
                                    formatTime={(at) => format.dateTime(at)}
                                />
                            ))}
                        </div>
                    </>
                ) : null}

                {report ? (
                    <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground">
                        {report.latest ? (
                            <div className="flex min-w-0 flex-wrap gap-1">
                                <dt>{t("connectivity.speed.lastTest")}</dt>
                                <dd className="text-foreground">
                                    <RelativeTime iso={new Date(report.latest.at).toISOString()} />
                                    {report.latest.ok ? null : ` - ${t("connectivity.speed.lastFailed")}`}
                                </dd>
                            </div>
                        ) : null}
                        <div className="flex min-w-0 flex-wrap gap-1">
                            <dt>{t("connectivity.speed.nextTest")}</dt>
                            <dd className="text-foreground">
                                {report.nextAt === null ? (
                                    t("connectivity.speed.scheduleOff")
                                ) : report.nextAt <= Date.now() ? (
                                    t("connectivity.speed.soon")
                                ) : (
                                    <RelativeTime iso={new Date(report.nextAt).toISOString()} tense="future" />
                                )}
                            </dd>
                        </div>
                        <div className="flex min-w-0 flex-wrap gap-1">
                            <dt>{t("connectivity.speed.month")}</dt>
                            <dd className="text-foreground">
                                {t("connectivity.speed.monthUsage", {
                                    used: format.number(report.monthBytes / MB, { maximumFractionDigits: 0 }),
                                    budget: format.number(budgetBytes(report.settings) / MB, {
                                        maximumFractionDigits: 0
                                    })
                                })}
                            </dd>
                        </div>
                    </dl>
                ) : null}
            </CardBody>
        </Card>
    );
}

function SpeedTile({
    label,
    value,
    band,
    learning,
    degraded,
    format
}: {
    label: string;
    value: number | null;
    band: Band | null;
    learning: number | null;
    degraded: boolean;
    format: (value: number) => string;
}) {
    const t = useTranslations("watch");
    return (
        <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-3">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs text-muted-foreground" title={label}>
                    {label}
                </span>
                {degraded ? <Badge variant="warning">{t("connectivity.speed.belowNormal")}</Badge> : null}
            </div>
            <span className="text-lg font-semibold tabular-nums">{value === null ? "-" : format(value)}</span>
            <span className="text-xs text-muted-foreground">
                {learning !== null
                    ? t("connectivity.speed.learning", { count: learning, min: BASELINE_MIN_TESTS })
                    : band
                      ? t("connectivity.speed.usual", {
                            median: format(band.median),
                            low: format(band.low),
                            high: format(band.high)
                        })
                      : t("connectivity.speed.noBaseline")}
            </span>
        </div>
    );
}
