"use client";

/**
 * The Starlink dish, when there is one: its state, what it reports about the sky
 * and the link, its alerts, and the outages and restarts it recorded. Read from
 * what Polaris last stored, so it paints at once and never waits on the dish. A
 * place without a dish gets nothing at all - not an empty card, not an error.
 */

import { useEffect } from "react";
import * as ui from "@polaris/ui";
import * as reads from "../reads";
import { Satellite } from "lucide-react";
import { formatSpan } from "@/lib/connectivity/outages";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { StarlinkView } from "@/lib/router/starlink/service";

const REFRESH_MS = 60_000;

function Stat({ label, value }: { label: string; value: string | null }) {
    if (value === null) return null;
    return (
        <div className="flex min-w-0 flex-col">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="min-w-0 truncate text-sm" title={value}>
                {value}
            </dd>
        </div>
    );
}

export function StarlinkPanel() {
    const t = useTranslations("router");
    const format = useDisplayFormat();
    const read = useVpnRead(
        "router:starlink",
        () => reads.readStarlinkAction(),
        t("errors.generic")
    );
    const poll = read.poll;
    useEffect(() => {
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") poll();
        }, REFRESH_MS);
        return () => clearInterval(timer);
    }, [poll]);

    const view: StarlinkView | null = read.data?.starlink ?? null;
    // No dish, or nothing read yet: the screen carries on without it.
    if (!view) return null;

    const status = view.snapshot?.status ?? null;
    const span = (seconds: number) =>
        formatSpan(seconds * 1000, (form, values) => t(`equipment.starlink.span.${form}`, values));
    const mbps = (bps: number | null) =>
        bps === null ? null : t("equipment.starlink.mbps", { value: (bps / 1e6).toFixed(1) });
    const percent = (fraction: number | null, digits = 0) =>
        fraction === null
            ? null
            : t("equipment.starlink.percent", { value: (fraction * 100).toFixed(digits) });
    const latency = view.snapshot?.pingLatencyMs ?? status?.pingLatencyMs ?? null;
    const drop = view.snapshot?.pingDropRate ?? status?.pingDropRate ?? null;
    const stateWords = status
        ? status.state === "connected" || status.state === "searching"
            ? t(`equipment.starlink.states.${status.state}`)
            : t(`equipment.starlink.causes.${status.state}` as Parameters<typeof t>[0])
        : null;
    const alerts = status?.alerts ?? [];

    return (
        <ui.Card>
            <ui.CardHeader className="flex min-w-0 flex-row flex-wrap items-center gap-2">
                <Satellite className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <ui.CardTitle className="min-w-0 truncate">
                    {t("equipment.starlink.title")}
                </ui.CardTitle>
                {stateWords ? (
                    <ui.Badge
                        variant={
                            !view.reachable
                                ? "warning"
                                : status?.state === "connected"
                                  ? "success"
                                  : "warning"
                        }
                    >
                        {stateWords}
                    </ui.Badge>
                ) : null}
            </ui.CardHeader>
            <ui.CardBody className="flex min-w-0 flex-col gap-4">
                {view.shadowed ? (
                    <p role="status" className="min-w-0 text-sm text-muted-foreground">
                        {t("equipment.starlink.shadowed")}
                    </p>
                ) : null}
                {!view.reachable && view.lastSeenAt ? (
                    <p role="status" className="min-w-0 text-sm text-muted-foreground">
                        {t("equipment.starlink.stale", {
                            time: format.dateTime(Date.parse(view.lastSeenAt))
                        })}
                    </p>
                ) : null}
                {status ? (
                    <dl className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-x-4 gap-y-3">
                        <Stat
                            label={t("equipment.starlink.uptime")}
                            value={status.uptimeS === null ? null : span(status.uptimeS)}
                        />
                        <Stat
                            label={t("equipment.starlink.obstruction")}
                            value={
                                percent(status.obstructedFraction, 1) === null
                                    ? null
                                    : `${percent(status.obstructedFraction, 1)}${
                                          status.currentlyObstructed
                                              ? ` - ${t("equipment.starlink.obstructedNow")}`
                                              : ""
                                      }`
                            }
                        />
                        <Stat
                            label={t("equipment.starlink.latency")}
                            value={
                                latency === null
                                    ? null
                                    : t("equipment.starlink.ms", { value: Math.round(latency) })
                            }
                        />
                        <Stat label={t("equipment.starlink.drop")} value={percent(drop, 1)} />
                        <Stat label={t("equipment.starlink.down")} value={mbps(status.downlinkBps)} />
                        <Stat label={t("equipment.starlink.up")} value={mbps(status.uplinkBps)} />
                        <Stat
                            label={t("equipment.starlink.ethernet")}
                            value={
                                status.ethernetMbps
                                    ? t("equipment.starlink.mbps", { value: status.ethernetMbps })
                                    : null
                            }
                        />
                        <Stat
                            label={t("equipment.starlink.firmware")}
                            value={status.softwareVersion}
                        />
                        <Stat
                            label={t("equipment.starlink.hardware")}
                            value={status.hardwareVersion}
                        />
                    </dl>
                ) : null}
                {status ? (
                    <>
                        <section className="flex min-w-0 flex-col gap-1">
                            <h3 className="text-sm font-medium">{t("equipment.starlink.alerts")}</h3>
                            {alerts.length === 0 ? (
                                <p className="text-sm text-muted-foreground">
                                    {t("equipment.starlink.noAlerts")}
                                </p>
                            ) : (
                                <ul className="flex min-w-0 flex-wrap gap-2">
                                    {alerts.map((alert) => (
                                        <li key={alert}>
                                            <ui.Badge variant="warning">
                                                {t(`equipment.starlink.alertNames.${alert}` as Parameters<typeof t>[0])}
                                            </ui.Badge>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </section>
                        <section className="flex min-w-0 flex-col gap-2">
                            <h3 className="text-sm font-medium">{t("equipment.starlink.outages")}</h3>
                            {view.events.length === 0 ? (
                                <p className="text-sm text-muted-foreground">
                                    {t("equipment.starlink.outagesEmpty")}
                                </p>
                            ) : (
                                <ul className="flex max-h-64 min-w-0 flex-col divide-y divide-border overflow-y-auto overscroll-contain rounded-md border border-border">
                                    {view.events.map((event) => {
                                        const words =
                                            event.kind === "reboot"
                                                ? t("equipment.starlink.reboot")
                                                : t("equipment.starlink.outage", {
                                                      cause: t(
                                                          `equipment.starlink.causes.${event.cause ?? "unknown"}` as Parameters<typeof t>[0]
                                                      )
                                                  });
                                        return (
                                            <li
                                                key={`${event.kind}-${event.at}`}
                                                className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm"
                                            >
                                                <span className="min-w-0 truncate" title={words}>
                                                    {words}
                                                    {event.kind === "outage"
                                                        ? ` - ${span(event.durationSeconds)}`
                                                        : ""}
                                                </span>
                                                <time
                                                    className="shrink-0 text-xs text-muted-foreground"
                                                    dateTime={event.at}
                                                >
                                                    {format.dateTime(Date.parse(event.at))}
                                                </time>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                        </section>
                    </>
                ) : null}
            </ui.CardBody>
        </ui.Card>
    );
}
