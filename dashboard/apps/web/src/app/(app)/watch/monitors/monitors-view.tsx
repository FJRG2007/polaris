"use client";

/**
 * The monitor list: state, uptime, latest latency and the last beats of each.
 * A monitor that has not run yet is asked about every couple of seconds, so its
 * first result appears where it was added.
 */

import { CodeDialog } from "./code-dialog";
import Link from "next/link";
import { Activity, Plus } from "lucide-react";
import { MonitorDialog } from "./monitor-dialog";
import { useCallback, useEffect, useState } from "react";
import { monitorListAction } from "./actions";
import type { MonitorList, MonitorRow } from "@/lib/monitors/views";
import { useLiveRead } from "@/components/use-live-resource";
import { useSearchParams, useRouter } from "next/navigation";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { HeartbeatBar, MonitorDot, monitorState, monitorTitle } from "./monitor-state";
import { Badge, Button, EmptyState, Input, PageHeader, Select, Skeleton } from "@polaris/ui";

export const FAST_POLL_MS = 2000;
export const POLL_MS = 15_000;
const PAGE = 100;

/** Whether a result is on its way: enabled, dialed by Polaris and never run. */
export function awaitingFirstRun(monitor: MonitorRow): boolean {
    return monitor.enabled && monitor.kind !== "push" && monitor.lastCheckedAt === null;
}

const percent = (value: number | null) => (value === null ? "-" : `${value}%`);

export function MonitorsView() {
    const t = useTranslations("watch");
    const router = useRouter();
    const params = useSearchParams();
    const component = params.get("component") ?? "";
    const [adding, setAdding] = useState(() => params.get("new") === "1");
    const [coding, setCoding] = useState(false);
    const [typed, setTyped] = useState("");
    const [query, setQuery] = useState("");
    const [tag, setTag] = useState("");
    const [limit, setLimit] = useState(PAGE);
    const [fast, setFast] = useState(false);

    useEffect(() => {
        const timer = setTimeout(() => setQuery(typed.trim()), 250);
        return () => clearTimeout(timer);
    }, [typed]);

    const load = useCallback(async (): Promise<MonitorList> => {
        const answer = await monitorListAction({ limit, query, tag });
        if ("error" in answer) throw new Error(answer.error);
        return answer.list;
    }, [limit, query, tag]);
    const { data, error, refresh } = useLiveRead<MonitorList>({
        load,
        cacheKey: `watch:monitors:${limit}:${tag}:${query}`,
        intervalMs: fast ? FAST_POLL_MS : POLL_MS
    });
    const waiting = data?.monitors.some(awaitingFirstRun) ?? false;
    useEffect(() => setFast(waiting), [waiting]);

    const filtering = Boolean(query || tag);
    // Somebody who only edits a page makes a monitor for one of its services.
    const canAdd = Boolean(data?.canCreate && (data.manager || component));
    const close = () => {
        setAdding(false);
        if (params.get("new")) router.replace("/watch/monitors");
    };

    return (
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <PageHeader
                    title={t("monitors.list.title")}
                    description={t("monitors.list.description")}
                />
                <div className="flex flex-wrap gap-2">
                    {data?.manager ? (
                        <Button variant="outline" size="sm" onClick={() => setCoding(true)}>
                            {t("monitors.code.open")}
                        </Button>
                    ) : null}
                    {canAdd ? (
                        <Button size="sm" onClick={() => setAdding(true)}>
                            <Plus aria-hidden /> {t("monitors.list.add")}
                        </Button>
                    ) : null}
                </div>
            </div>

            {data && (data.monitors.length > 0 || filtering) ? (
                <div className="flex flex-wrap items-center gap-2">
                    <Input
                        className="max-w-xs"
                        type="search"
                        value={typed}
                        maxLength={120}
                        aria-label={t("monitors.list.search")}
                        placeholder={t("monitors.list.search")}
                        onChange={(event) => setTyped(event.target.value)}
                    />
                    {data.tags.length > 0 ? (
                        <div className="w-44">
                            <Select
                                aria-label={t("monitors.list.tag")}
                                value={tag || "*"}
                                onValueChange={(next) => setTag(next === "*" ? "" : next)}
                                options={[
                                    { value: "*", label: t("monitors.list.allTags") },
                                    ...data.tags.map((one) => ({ value: one, label: one }))
                                ]}
                            />
                        </div>
                    ) : null}
                    {data.down > 0 ? (
                        <Badge className="border-danger-edge text-danger">
                            {t("monitors.list.down", { count: data.down })}
                        </Badge>
                    ) : null}
                </div>
            ) : null}

            {data === null ? (
                error ? (
                    <div className="flex flex-col items-start gap-2">
                        <p className="text-sm text-muted-foreground">{error}</p>
                        <Button variant="outline" size="sm" onClick={() => refresh()}>
                            {t("monitors.actions.retry")}
                        </Button>
                    </div>
                ) : (
                    <div className="flex flex-col gap-2" aria-busy>
                        <Skeleton className="h-14 w-full" />
                        <Skeleton className="h-14 w-full" />
                        <Skeleton className="h-14 w-full" />
                    </div>
                )
            ) : data.monitors.length === 0 ? (
                <EmptyState
                    icon={<Activity />}
                    title={t(filtering ? "monitors.list.noMatch" : "monitors.list.emptyTitle")}
                    description={filtering ? undefined : t("monitors.list.emptyBody")}
                    action={
                        canAdd && !filtering ? (
                            <Button onClick={() => setAdding(true)}>{t("monitors.list.add")}</Button>
                        ) : undefined
                    }
                />
            ) : (
                <ul className="divide-y divide-border rounded-lg border border-border bg-card">
                    {data.monitors.map((monitor) => (
                        <li key={monitor.id}>
                            <Link
                                href={`/watch/monitors/${monitor.id}`}
                                className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 hover:bg-card-hover"
                            >
                                <span className="flex min-w-0 flex-1 basis-56 items-center gap-2">
                                    <MonitorDot monitor={monitor} />
                                    <span className="min-w-0">
                                        <span
                                            className="block truncate text-sm font-medium"
                                            title={monitorTitle(monitor)}
                                        >
                                            {monitorTitle(monitor)}
                                        </span>
                                        <span
                                            className="block truncate text-xs text-muted-foreground"
                                            title={monitor.target}
                                        >
                                            {[
                                                t(
                                                    `monitors.check.kinds.${monitor.kind as "http"}`
                                                ),
                                                awaitingFirstRun(monitor)
                                                    ? t("monitors.check.waiting")
                                                    : monitorState(monitor) === "down"
                                                      ? t(
                                                            `monitors.checkError.${(monitor.lastError ?? "network") as "network"}`
                                                        )
                                                      : monitor.target,
                                                ...monitor.tags
                                            ]
                                                .filter(Boolean)
                                                .join(" - ")}
                                        </span>
                                    </span>
                                </span>
                                <HeartbeatBar beats={monitor.beats} />
                                <span className="w-16 text-end text-xs tabular-nums">
                                    {monitor.lastLatencyMs === null
                                        ? "-"
                                        : `${monitor.lastLatencyMs} ms`}
                                </span>
                                <dl className="flex gap-3 text-xs tabular-nums">
                                    {(["24h", "7d", "30d"] as const).map((window) => (
                                        <div key={window} className="w-14 text-end">
                                            <dt className="text-muted-foreground">{window}</dt>
                                            <dd>{percent(monitor.uptime[window])}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </Link>
                        </li>
                    ))}
                </ul>
            )}
            {data?.more ? (
                <Button
                    variant="outline"
                    size="sm"
                    className="self-center"
                    onClick={() => setLimit((current) => current + PAGE)}
                >
                    {t("monitors.list.more")}
                </Button>
            ) : null}

            {coding ? (
                <CodeDialog open onClose={() => setCoding(false)} onImported={() => refresh()} />
            ) : null}

            {adding && data && canAdd ? (
                <MonitorDialog
                    manager={data.manager}
                    monitor={null}
                    componentId={component}
                    onClose={close}
                    onSaved={() => {
                        close();
                        setFast(true);
                        refresh();
                    }}
                />
            ) : null}
        </div>
    );
}
