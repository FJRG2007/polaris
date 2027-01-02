"use client";

/**
 * Whether this server is kept from being taken down by one of its services, what
 * is being held back right now, and what had to be done lately. The switches save
 * as they are pressed and go back if the save is refused.
 */

import { formatBytes } from "@polaris/core";
import { Badge, Switch } from "@polaris/ui";
import { useCallback, useState } from "react";
import { serverOverload } from "./servers-polls";
import { useDisplayFormat } from "@/components/display-format";
import { NOT_ANSWERING, type GuardChoice } from "@/lib/overload-guard/report";
import { useLiveRead } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    setOverloadAction,
    setUpkeepAction,
    type OverloadEvent,
    type OverloadView
} from "./overload-actions";

const POLL_MS = 30_000;

/** The badge beside the title: how the guard is doing. */
const STATE_BADGE = {
    running: "success",
    starting: "neutral",
    stopped: "danger",
    unreachable: "warning",
    unavailable: "neutral"
} as const satisfies Record<OverloadView["state"], string>;

function EventLine({ event }: { event: OverloadEvent }) {
    const t = useTranslations("servers");
    const format = useDisplayFormat();
    const service = event.service ?? t("overload.unknownService");
    const inBytes = event.kind !== "cpu-held";
    return (
        <li className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1.5 text-sm">
            <span className="min-w-0 break-words">
                {t(`overload.event.${event.detail === NOT_ANSWERING ? "revived" : event.kind}`, {
                    service,
                    who: event.detail ?? "-",
                    used: inBytes ? formatBytes(event.used) : `${event.used}%`,
                    limit: inBytes ? formatBytes(event.limit) : `${event.limit}%`
                })}
            </span>
            <time className="shrink-0 text-xs text-muted-foreground">
                {format.dateTime(new Date(event.at * 1000).toISOString())}
            </time>
        </li>
    );
}

export function OverloadPanel({ server }: { server: string }) {
    const t = useTranslations("servers");
    const [error, setError] = useState("");
    const {
        data,
        error: loadError,
        replace
    } = useLiveRead({
        load: useCallback((signal: AbortSignal) => serverOverload(server, signal), [server]),
        cacheKey: `servers.overload.${server}`,
        intervalMs: POLL_MS
    });
    const view = data?.view ?? null;
    const choice = view?.choice ?? null;

    async function choose(next: GuardChoice) {
        if (!view) return;
        setError("");
        replace({ view: { ...view, choice: next } });
        const result = await setOverloadAction(server, next).catch(() => ({
            error: t("overload.saveFailed")
        }));
        if (result.error) {
            replace({ view });
            setError(result.error);
        }
    }

    async function keep(kind: "reserve" | "watchdog", wanted: boolean) {
        if (!view) return;
        setError("");
        replace({ view: { ...view, [kind]: { wanted, found: null } } });
        const result = await setUpkeepAction(server, { kind, wanted }).catch(() => ({
            error: t("overload.saveFailed")
        }));
        if (result.error) {
            replace({ view });
            setError(result.error);
        }
    }

    const failed = error || data?.error || (loadError && !view ? t("overload.loadFailed") : "");
    const usable = view !== null && view.state !== "unavailable";

    return (
        <section className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                    <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {t("overload.title")}
                        {view && choice?.enabled ? (
                            <Badge variant={STATE_BADGE[view.state]}>
                                {t(`overload.state.${view.state}`)}
                            </Badge>
                        ) : null}
                    </h3>
                    <p className="text-xs text-muted-foreground">
                        {view?.state === "unavailable"
                            ? t("overload.unavailable")
                            : t("overload.hint")}
                    </p>
                </div>
                {choice === null && !failed ? (
                    <div
                        className="h-5 w-9 shrink-0 animate-pulse rounded-full bg-muted"
                        aria-busy="true"
                    />
                ) : (
                    <Switch
                        checked={choice?.enabled === true}
                        onChange={(enabled) => choice && void choose({ ...choice, enabled })}
                        disabled={!usable || choice === null}
                        aria-label={t("overload.title")}
                    />
                )}
            </div>

            {usable && choice?.enabled ? (
                <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className="text-sm">{t("overload.restart")}</span>
                        <span className="text-xs text-muted-foreground">
                            {t("overload.restartHint")}
                        </span>
                    </div>
                    <Switch
                        checked={choice.restart}
                        onChange={(restart) => void choose({ ...choice, restart })}
                        aria-label={t("overload.restart")}
                    />
                </div>
            ) : null}

            {usable && view ? (
                <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className="text-sm">{t("overload.reserve.title")}</span>
                        <span className="text-xs text-muted-foreground">
                            {view.reserve.found
                                ? t(`overload.reserve.${view.reserve.found.state}`, {
                                      size: formatBytes(view.reserve.found.megabytes * 1024 ** 2)
                                  })
                                : t("overload.reserve.hint")}
                        </span>
                    </div>
                    <Switch
                        checked={view.reserve.wanted}
                        onChange={(wanted) => void keep("reserve", wanted)}
                        aria-label={t("overload.reserve.title")}
                    />
                </div>
            ) : null}

            {usable && view ? (
                <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className="text-sm">{t("overload.watchdog.title")}</span>
                        <span className="text-xs text-muted-foreground">
                            {t(`overload.watchdog.${view.watchdog.found ?? "hint"}`)}
                        </span>
                    </div>
                    <Switch
                        checked={view.watchdog.wanted}
                        onChange={(wanted) => void keep("watchdog", wanted)}
                        aria-label={t("overload.watchdog.title")}
                    />
                </div>
            ) : null}

            {view?.holds.map((hold) => (
                <p
                    key={`${hold.kind}:${hold.service}`}
                    className="rounded-md border border-border bg-background px-3 py-2 text-sm"
                >
                    {t(`overload.held.${hold.kind}`, { service: hold.service })}
                </p>
            ))}

            {view && view.events.length > 0 ? (
                <ul className="flex flex-col divide-y divide-border">
                    {view.events.map((event) => (
                        <EventLine key={event.seq} event={event} />
                    ))}
                </ul>
            ) : view?.state === "running" && choice?.enabled ? (
                <p className="text-xs text-muted-foreground">{t("overload.quiet")}</p>
            ) : null}

            {failed ? <p className="text-sm text-danger">{failed}</p> : null}
        </section>
    );
}
