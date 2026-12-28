"use client";

/**
 * Analytics, recordings: the visits recorded for a site, newest first, narrowed by
 * country, device, referrer and what happened in them (a custom event, rage clicks,
 * dead clicks). A row opens the player; the list is a cursor walk filtered in the
 * database, so a site with thousands of recordings opens as fast as one with ten.
 */

import { Video } from "lucide-react";
import { LoadMore } from "./load-more";
import { duration } from "./analytics-format";
import { ReplayPlayer, replayDepartures } from "./replay-player";
import { useEffect, useMemo, useState } from "react";
import { useRecordingState } from "./heatmaps-panel";
import { ClientMark } from "./client-mark";
import { CollectingOff, TurnOnRecording } from "./turn-on-recording";
import type { PanelProps } from "./analytics-reports";
import type { ReplayRow } from "@/lib/analytics-replay";
import { RelativeTime } from "@/components/relative-time";
import { useCursorList } from "../telemetry/use-cursor-list";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Flag, Labelled, useCountryName } from "./sessions-panel";
import { Badge, Button, EmptyState, Select, Skeleton, cn } from "@polaris/ui";
import { getReplayFacetsAction, listReplaysAction, type ReplayFacets } from "./recording-actions";

const ALL = "";

export function ReplaysPanel(props: PanelProps) {
    const t = useTranslations("analytics");
    const { scope, siteId } = props;
    const { state, error, update } = useRecordingState(scope, siteId);
    const countryName = useCountryName();
    const range = props.data.range;
    const [country, setCountry] = useState(ALL);
    const [device, setDevice] = useState(ALL);
    const [referrer, setReferrer] = useState(ALL);
    const [hasEvent, setHasEvent] = useState(false);
    const [rage, setRage] = useState(false);
    const [dead, setDead] = useState(false);
    const [facets, setFacets] = useState<ReplayFacets | null>(null);
    const [open, setOpen] = useState<ReplayRow | null>(null);

    useEffect(() => {
        let live = true;
        void getReplayFacetsAction({ scopeType: scope, scopeId: siteId }).then(
            (result) => live && setFacets(result.facets ?? null)
        );
        return () => {
            live = false;
        };
    }, [scope, siteId]);

    const key = [scope, siteId, range, country, device, referrer, hasEvent, rage, dead].join("|");
    const list = useCursorList<ReplayRow>(
        async (cursor) => {
            const result = await listReplaysAction({
                scopeType: scope,
                scopeId: siteId,
                range,
                cursor,
                ...(country ? { country } : {}),
                ...(device ? { device } : {}),
                ...(referrer ? { referrer } : {}),
                ...(hasEvent ? { hasEvent: true } : {}),
                ...(rage ? { rage: true } : {}),
                ...(dead ? { dead: true } : {})
            });
            if (result.error || !result.rows) return { error: result.error ?? t("replays.failed") };
            return { data: { items: result.rows, next: result.next ?? null } };
        },
        key,
        undefined,
        "analytics-replays"
    );

    const narrowed =
        country !== ALL || device !== ALL || referrer !== ALL || hasEvent || rage || dead;
    const options = useMemo(
        () => ({
            countries: [
                { value: ALL, label: t("replays.allCountries") },
                ...(facets?.countries ?? []).map((code) => ({
                    value: code,
                    label: countryName(code)
                }))
            ],
            devices: [
                { value: ALL, label: t("replays.allDevices") },
                ...(facets?.devices ?? []).map((value) => ({ value, label: value }))
            ],
            referrers: [
                { value: ALL, label: t("replays.allReferrers") },
                ...(facets?.referrers ?? []).map((value) => ({ value, label: value }))
            ]
        }),
        [facets, countryName, t]
    );

    if (error) return <p className="text-sm text-danger-ink">{t("replays.failed")}</p>;
    if (!state) return <Skeleton className="h-48 w-full" />;

    const leaving = replayDepartures.useLeaving();
    const listed = list.items?.filter((row) => !leaving.has(row.id)) ?? null;
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <CollectingOff scope={scope} siteId={siteId} state={state} onOn={update} />
            {!state.replay && (listed?.length ?? 0) === 0 ? (
                <EmptyState
                    bare
                    icon={<Video className="size-5" />}
                    title={t("replays.off")}
                    description={t("replays.offHint")}
                    action={
                        <TurnOnRecording
                            scope={scope}
                            siteId={siteId}
                            feature="replay"
                            state={state}
                            onOn={update}
                            label={t("replays.turnOn")}
                        />
                    }
                />
            ) : (
                <>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <Select
                            value={country}
                            aria-label={t("replays.country")}
                            className="h-8 w-40"
                            options={options.countries}
                            onValueChange={setCountry}
                        />
                        <Select
                            value={device}
                            aria-label={t("replays.device")}
                            className="h-8 w-36"
                            options={options.devices}
                            onValueChange={setDevice}
                        />
                        <Select
                            value={referrer}
                            aria-label={t("replays.referrer")}
                            className="h-8 w-40"
                            options={options.referrers}
                            onValueChange={setReferrer}
                        />
                        <Toggle
                            on={hasEvent}
                            onChange={setHasEvent}
                            label={t("replays.hasEvent")}
                        />
                        <Toggle on={rage} onChange={setRage} label={t("replays.rage")} />
                        <Toggle on={dead} onChange={setDead} label={t("replays.dead")} />
                    </div>
                    {listed === null ? (
                        <div className="flex flex-col gap-2">
                            {[0, 1, 2, 3, 4].map((row) => (
                                <Skeleton key={row} className="h-12 w-full" />
                            ))}
                        </div>
                    ) : listed.length === 0 ? (
                        <EmptyState
                            bare
                            icon={<Video className="size-5" />}
                            title={
                                list.error ||
                                (narrowed ? t("replays.noneFiltered") : t("replays.none"))
                            }
                            description={list.error || narrowed ? undefined : t("replays.noneHint")}
                        />
                    ) : (
                        <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                            {listed.map((row) => (
                                <li key={row.id}>
                                    <button
                                        type="button"
                                        onClick={() => setOpen(row)}
                                        className="flex w-full min-w-0 items-center gap-3 px-3 py-2.5 text-start hover:bg-muted/50"
                                    >
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span
                                                className="truncate text-sm font-medium"
                                                title={row.entryPath}
                                            >
                                                {row.entryPath}
                                            </span>
                                            <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                                                <RelativeTime iso={row.startedAt} />
                                                <span className="tabular-nums">
                                                    {duration(Math.round(row.durationMs / 1000))}
                                                </span>
                                                {row.pages > 1 ? (
                                                    <span>
                                                        {t("replays.pagesCount", {
                                                            count: String(row.pages)
                                                        })}
                                                    </span>
                                                ) : null}
                                            </span>
                                        </span>
                                        <span className="hidden min-w-0 max-w-[10rem] sm:block">
                                            <Labelled
                                                icon={<Flag code={row.country} />}
                                                title={countryName(row.country)}
                                            >
                                                {countryName(row.country)}
                                            </Labelled>
                                        </span>
                                        <span
                                            className="hidden min-w-0 max-w-[10rem] items-center gap-2 text-sm text-muted-foreground md:flex"
                                            title={`${row.browser ?? ""} / ${row.os ?? ""}`}
                                        >
                                            <ClientMark type="browser" value={row.browser} />
                                            <span className="min-w-0 truncate">{[row.browser, row.os].filter(Boolean).join(" / ")}</span>
                                        </span>
                                        <span className="flex shrink-0 items-center gap-1">
                                            {row.rageClicks > 0 ? (
                                                <Badge variant="danger">
                                                    {t("replays.rageBadge", {
                                                        count: String(row.rageClicks)
                                                    })}
                                                </Badge>
                                            ) : null}
                                            {row.deadClicks > 0 ? (
                                                <Badge variant="neutral">
                                                    {t("replays.deadBadge", {
                                                        count: String(row.deadClicks)
                                                    })}
                                                </Badge>
                                            ) : null}
                                            {row.customEvents > 0 ? (
                                                <Badge variant="neutral">
                                                    {t("replays.eventBadge", {
                                                        count: String(row.customEvents)
                                                    })}
                                                </Badge>
                                            ) : null}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {list.more ? (
                        <LoadMore
                            onMore={list.loadMore}
                            loading={list.paging}
                            label={t("sessions.more")}
                        />
                    ) : null}
                </>
            )}
            {open ? (
                <ReplayPlayer
                    scope={scope}
                    siteId={siteId}
                    replay={open}
                    canEdit={state.canEdit}
                    onClose={() => setOpen(null)}
                    onDeleted={() => {
                        setOpen(null);
                        list.reload();
                    }}
                />
            ) : null}
        </div>
    );
}

function Toggle({
    on,
    onChange,
    label
}: {
    on: boolean;
    onChange: (next: boolean) => void;
    label: string;
}) {
    return (
        <Button
            type="button"
            size="sm"
            variant={on ? "secondary" : "outline"}
            aria-pressed={on}
            className={cn("h-8", on && "ring-1 ring-primary/40")}
            onClick={() => onChange(!on)}
        >
            {label}
        </Button>
    );
}
