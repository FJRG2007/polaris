"use client";

/**
 * The run history: searched, narrowed and paged by the server, the choices kept
 * in the address so a link reproduces the view.
 */

import Link from "next/link";
import { readPoll } from "@/lib/poll-fetch";
import { useSearchParams } from "next/navigation";
import { History, RefreshCw, SearchX, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { VirtualTableBody } from "@/components/paged-list/virtual-table-body";
import type { RunAutomationOption, RunRow, RunsPage } from "@/lib/automations/history";
import { PagedTableFilter, PagedTableToolbar } from "@/components/paged-list/paged-table";
import { cancelRunAction, listLegacyRunsAction, searchRunAutomationsAction } from "../actions";
import { AsyncSelect, Badge, Button, DateInput, EmptyState, Skeleton, useToast } from "@polaris/ui";
import {
    runPageQuerySchema,
    RUN_MODE_FILTERS,
    RUN_STATUS_FILTERS,
    RUN_TRIGGER_TYPES,
    type RunPageQuery
} from "@/lib/automations/run-query";
import {
    LoadFailed,
    nodeTitle,
    readCache,
    RowsSkeleton,
    StatusChip,
    useCachedAction,
    useRunError,
    when,
    writeCache
} from "../shared";

export function took(start: string | null, end: string | null): string {
    if (!start || !end) return "";
    const ms = Math.max(0, new Date(end).getTime() - new Date(start).getTime());
    const seconds = Math.round(ms / 1000);
    return ms < 1000
        ? `${ms}ms`
        : seconds < 60
          ? `${seconds}s`
          : seconds < 3600
            ? `${Math.round(seconds / 60)}m`
            : `${Math.round(seconds / 3600)}h`;
}

/** The address's own words, one per filter. Days there; instants are asked for. */
const PARAMS = ["q", "automation", "status", "mode", "trigger", "from", "to"] as const;
type Param = (typeof PARAMS)[number];

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The start of a day in the reader's time zone, `after` days later, as an instant. */
function instantOf(day: string, after = 0): string {
    if (!DAY.test(day)) return "";
    const date = new Date(`${day}T00:00:00`);
    if (Number.isNaN(date.getTime())) return "";
    date.setDate(date.getDate() + after);
    return date.toISOString();
}

type Answer = ({ ok: true } & RunsPage) | { ok: false; error: string };

function askPage(query: Partial<RunPageQuery>): Promise<Answer> {
    const sent = Object.fromEntries(Object.entries(query).filter(([, value]) => value));
    return readPoll<Answer>("/api/automations/runs", sent as Record<string, string>);
}

/**
 * The pages of one question. The last first page answered is drawn at once and
 * read again behind it; an answer to a question no longer asked is dropped.
 */
function useRunPages(query: Partial<RunPageQuery>) {
    const key = `polaris.automations.runs.${JSON.stringify(query)}`;
    const [held, setHeld] = useState<{ key: string; page: RunsPage } | null>(null);
    const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const latest = useRef({ key, query, held });
    latest.current = { key, query, held };
    const busy = useRef("");

    const refresh = useCallback(async () => {
        const asked = latest.current.key;
        setFailed(null);
        const answer = await askPage(latest.current.query).catch(() => null);
        if (asked !== latest.current.key) return;
        if (!answer?.ok) return setFailed({ key: asked, message: answer?.error ?? "" });
        setHeld({ key: asked, page: answer });
        writeCache(asked, answer);
    }, []);

    useEffect(() => {
        const cached = readCache<RunsPage>(key);
        if (cached) setHeld({ key, page: cached.value });
        void refresh();
    }, [key, refresh]);

    const loadMore = useCallback(async () => {
        const { held: shown, key: asked, query: what } = latest.current;
        if (busy.current === asked || shown?.key !== asked || !shown.page.next) return;
        busy.current = asked;
        setLoadingMore(true);
        setFailed(null);
        const answer = await askPage({ ...what, cursor: shown.page.next }).catch(() => null);
        if (busy.current === asked) {
            busy.current = "";
            setLoadingMore(false);
        }
        if (asked !== latest.current.key) return;
        if (!answer?.ok) return setFailed({ key: asked, message: answer?.error ?? "" });
        setHeld((current) => {
            if (current?.key !== asked) return current;
            const seen = new Set(current.page.rows.map((row) => row.id));
            const added = answer.rows.filter((row) => !seen.has(row.id));
            return { key: asked, page: { ...answer, rows: [...current.page.rows, ...added] } };
        });
    }, []);

    const patch = useCallback((change: (row: RunRow) => RunRow) => {
        setHeld((current) =>
            current
                ? { ...current, page: { ...current.page, rows: current.page.rows.map(change) } }
                : current
        );
    }, []);

    return {
        data: held?.key === key ? held.page : null,
        error: failed?.key === key ? failed.message : null,
        loadingMore: loadingMore && busy.current === key,
        loadMore,
        refresh,
        patch
    };
}

export function RunsView() {
    const t = useTranslations("automations");
    const toast = useToast();
    const params = useSearchParams();
    const chosen = Object.fromEntries(
        PARAMS.map((name) => [name, params.get(name) ?? ""])
    ) as Record<Param, string>;

    const choose = useCallback((name: Param, value: string) => {
        const next = new URLSearchParams(window.location.search);
        if (value) next.set(name, value);
        else next.delete(name);
        const search = next.toString();
        window.history.replaceState(null, "", search ? `?${search}` : window.location.pathname);
    }, []);

    const [typed, setTyped] = useState(chosen.q);
    useEffect(() => setTyped((now) => (now.trim() === chosen.q ? now : chosen.q)), [chosen.q]);
    useEffect(() => {
        if (typed.trim() === chosen.q) return;
        const timer = setTimeout(() => choose("q", typed.trim()), 250);
        return () => clearTimeout(timer);
    }, [typed, chosen.q, choose]);

    // An address somebody typed wrong reads as no filter, never as a failure.
    const field = <K extends keyof RunPageQuery>(name: K, value: string) => {
        const parsed = runPageQuerySchema.shape[name].safeParse(value || undefined);
        return (parsed.success ? parsed.data : undefined) as RunPageQuery[K] | undefined;
    };
    const needle = chosen.q.toLocaleLowerCase();
    const query: Partial<RunPageQuery> = {
        search: field("search", chosen.q),
        searchTriggers: needle
            ? RUN_TRIGGER_TYPES.filter((type) =>
                  nodeTitle(t, type).toLocaleLowerCase().includes(needle)
              ).join(",")
            : "",
        automationId: field("automationId", chosen.automation),
        status: field("status", chosen.status),
        mode: field("mode", chosen.mode),
        trigger: field("trigger", chosen.trigger),
        from: instantOf(chosen.from),
        to: instantOf(chosen.to, 1)
    };
    const { data, error, loadingMore, loadMore, refresh, patch } = useRunPages(query);
    const filtered = PARAMS.some((name) => chosen[name] !== "");

    const cancel = async (row: RunRow) => {
        patch((each) =>
            each.id === row.id ? { ...each, status: "cancelled", canCancel: false } : each
        );
        const answer = await cancelRunAction(row.id).catch(() => null);
        if (!answer?.ok) {
            patch((each) => (each.id === row.id ? row : each));
            toast.show({ title: answer?.error || t("runs.cancelFailed") });
            return;
        }
        toast.show({ title: t("runs.cancelled") });
    };

    const statusLabel = (status: (typeof RUN_STATUS_FILTERS)[number]) =>
        status === "all"
            ? t("runs.anyStatus")
            : status === "failures"
              ? t("runs.anyFailure")
              : status === "active"
                ? t("runView.filterActive")
                : t(`status.${status}`);
    const modeLabels = {
        live: t("runs.modeLive"),
        test: t("runs.modeTest"),
        all: t("runs.modeAll")
    };
    const triggers: readonly string[] =
        query.trigger && !(RUN_TRIGGER_TYPES as readonly string[]).includes(query.trigger)
            ? [...RUN_TRIGGER_TYPES, query.trigger]
            : RUN_TRIGGER_TYPES;

    return (
        <div className="space-y-4">
            <PagedTableToolbar query={typed} setQuery={setTyped} searchLabel={t("runs.search")}>
                <AutomationFilter
                    value={query.automationId ?? ""}
                    onChange={(value) => choose("automation", value)}
                />
                <PagedTableFilter
                    label={t("runs.status")}
                    value={query.status ?? "all"}
                    options={RUN_STATUS_FILTERS.map((value) => ({
                        value,
                        label: statusLabel(value)
                    }))}
                    onChange={(value) => choose("status", value === "all" ? "" : value)}
                />
                <PagedTableFilter
                    label={t("runs.trigger")}
                    value={query.trigger || "all"}
                    options={[
                        { value: "all", label: t("runs.anyTrigger") },
                        ...triggers.map((value) => ({ value, label: nodeTitle(t, value) }))
                    ]}
                    onChange={(value) => choose("trigger", value === "all" ? "" : value)}
                />
                {data?.canSeeTests ? (
                    <PagedTableFilter
                        label={t("runs.mode")}
                        value={query.mode ?? "live"}
                        options={RUN_MODE_FILTERS.map((value) => ({
                            value,
                            label: modeLabels[value]
                        }))}
                        onChange={(value) => choose("mode", value === "live" ? "" : value)}
                    />
                ) : null}
                <div className="min-w-0 sm:w-40">
                    <DateInput
                        mode="date"
                        aria-label={t("runs.from")}
                        placeholder={t("runs.from")}
                        value={chosen.from}
                        max={chosen.to || undefined}
                        onValueChange={(value) => choose("from", value)}
                    />
                </div>
                <div className="min-w-0 sm:w-40">
                    <DateInput
                        mode="date"
                        aria-label={t("runs.to")}
                        placeholder={t("runs.to")}
                        value={chosen.to}
                        min={chosen.from || undefined}
                        onValueChange={(value) => choose("to", value)}
                    />
                </div>
                <Button variant="outline" size="sm" onClick={() => void refresh()}>
                    <RefreshCw aria-hidden="true" />
                    {t("runs.refresh")}
                </Button>
            </PagedTableToolbar>
            {!data ? (
                error !== null ? (
                    <LoadFailed
                        message={error || t("runs.loadFailed")}
                        onRetry={() => void refresh()}
                    />
                ) : (
                    <RowsSkeleton />
                )
            ) : data.rows.length === 0 ? (
                filtered ? (
                    <EmptyState
                        icon={<SearchX aria-hidden="true" />}
                        title={t("runView.emptyFiltered")}
                        description={t("runs.emptyFilteredHint")}
                        action={
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                    setTyped("");
                                    window.history.replaceState(null, "", window.location.pathname);
                                }}
                            >
                                {t("runs.clearFilters")}
                            </Button>
                        }
                    />
                ) : (
                    <EmptyState
                        icon={<History aria-hidden="true" />}
                        title={t("runs.empty")}
                        description={t("runs.emptyHint")}
                    />
                )
            ) : (
                <>
                    <RunsTable
                        rows={data.rows}
                        loadingMore={loadingMore}
                        // A failed page waits for the retry button rather than being asked again.
                        onNearEnd={error === null ? loadMore : undefined}
                        onCancel={(row) => void cancel(row)}
                    />
                    {error !== null ? (
                        <LoadFailed
                            message={error || t("runs.loadFailed")}
                            onRetry={() => void (data.next ? loadMore() : refresh())}
                        />
                    ) : null}
                </>
            )}
            {query.automationId ? <BeforeTheMove automationId={query.automationId} /> : null}
        </div>
    );
}

function AutomationFilter({
    value,
    onChange
}: {
    value: string;
    onChange: (value: string) => void;
}) {
    const t = useTranslations("automations");
    const ask = async (input: { search?: string; cursor?: string; id?: string }) => {
        const answer = await searchRunAutomationsAction(input);
        if (!answer.ok) throw new Error(answer.error);
        return answer;
    };
    return (
        <AsyncSelect<RunAutomationOption>
            className="sm:w-52"
            aria-label={t("runs.automation")}
            searchPlaceholder={t("runs.searchAutomations")}
            cacheKey="automations.runs.automation"
            fixed={[{ value: "all", label: t("runs.anyAutomation") }]}
            value={value || "all"}
            onValueChange={(next) => onChange(next === "all" ? "" : next)}
            load={({ query, cursor }) =>
                ask({ search: query || undefined, cursor: cursor ?? undefined })
            }
            resolve={async (id) => (await ask({ id })).items[0] ?? null}
            itemValue={(item) => item.id}
            itemLabel={(item) => item.name}
        />
    );
}

function RunsTable({
    rows,
    loadingMore,
    onNearEnd,
    onCancel
}: {
    rows: readonly RunRow[];
    loadingMore: boolean;
    onNearEnd?: () => void;
    onCancel: (row: RunRow) => void;
}) {
    const t = useTranslations("automations");
    const locale = useLocale();
    const words = useRunError();
    return (
        <div className="overflow-hidden rounded-lg border border-border">
            <table className="w-full table-fixed text-sm">
                <thead className="border-b border-border text-xs text-muted-foreground">
                    <tr>
                        <th className="p-3 text-start font-medium">{t("runs.automation")}</th>
                        <th className="w-28 p-3 text-start font-medium">{t("runs.status")}</th>
                        <th className="hidden w-44 p-3 text-start font-medium md:table-cell">
                            {t("runs.started")}
                        </th>
                        <th className="hidden w-20 p-3 text-start font-medium sm:table-cell">
                            {t("runs.duration")}
                        </th>
                        <th className="w-12 p-2">
                            <span className="sr-only">{t("runs.cancel")}</span>
                        </th>
                    </tr>
                </thead>
                <VirtualTableBody
                    items={rows}
                    estimate={57}
                    colSpan={5}
                    getKey={(row) => row.id}
                    onNearEnd={onNearEnd}
                    footer={
                        loadingMore ? (
                            <tr aria-hidden="true">
                                <td colSpan={5} className="p-3">
                                    <Skeleton className="h-8 w-full" />
                                </td>
                            </tr>
                        ) : null
                    }
                    renderRow={(row, virtual) => {
                        const started = when(row.startedAt ?? row.queuedAt, locale);
                        const detail = [
                            row.triggerType ? nodeTitle(t, row.triggerType) : "",
                            row.error ? words(row.error) : "",
                            row.finally === "failed" ? t("runs.finallyFailed") : ""
                        ]
                            .filter(Boolean)
                            .join(" - ");
                        return (
                            <tr key={row.id} {...virtual} className="border-b border-border">
                                <td className="p-3">
                                    <div className="flex min-w-0 items-center gap-2">
                                        <Link
                                            href={`/automations/runs/${row.id}`}
                                            prefetch={false}
                                            className="min-w-0 truncate font-medium hover:underline"
                                            title={`${t("runView.open")}: ${row.automationName}`}
                                        >
                                            {row.automationName}
                                        </Link>
                                        {row.test ? (
                                            <Badge variant="neutral">{t("runView.test")}</Badge>
                                        ) : null}
                                    </div>
                                    <p className="truncate text-xs text-muted-foreground md:hidden">
                                        {started}
                                    </p>
                                    <p
                                        className="truncate text-xs text-muted-foreground"
                                        title={detail}
                                    >
                                        {detail}
                                    </p>
                                </td>
                                <td className="p-3">
                                    <StatusChip status={row.status} />
                                </td>
                                <td className="hidden truncate p-3 text-xs text-muted-foreground md:table-cell">
                                    {started}
                                </td>
                                <td className="hidden p-3 text-xs text-muted-foreground sm:table-cell">
                                    {took(row.startedAt ?? row.queuedAt, row.finishedAt)}
                                </td>
                                <td className="p-2">
                                    {row.canCancel ? (
                                        <Button
                                            variant="ghost"
                                            size="icon-sm"
                                            aria-label={t("runs.cancel")}
                                            title={t("runs.cancel")}
                                            onClick={() => onCancel(row)}
                                        >
                                            <X aria-hidden="true" />
                                        </Button>
                                    ) : null}
                                </td>
                            </tr>
                        );
                    }}
                />
            </table>
        </div>
    );
}
/** What an automation an app moved here ran before the move: read-only, and absent when there was none. */
function BeforeTheMove({ automationId }: { automationId: string }) {
    const t = useTranslations("automations");
    const locale = useLocale();
    const { data } = useCachedAction(`polaris.automations.legacyRuns.${automationId}`, () =>
        listLegacyRunsAction(automationId)
    );
    if (!data || data.rows.length === 0) return null;
    return (
        <section className="space-y-2" aria-labelledby="runs-before-move">
            <div>
                <h2 id="runs-before-move" className="text-sm font-medium">
                    {t("runs.beforeMove")}
                </h2>
                <p className="text-xs text-muted-foreground">{t("runs.beforeMoveHint")}</p>
            </div>
            <ul className="divide-y divide-border rounded-lg border border-border">
                {data.rows.map((row) => (
                    <li key={row.id} className="flex items-center gap-3 p-3">
                        <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                            {when(row.startedAt, locale)}
                            {row.finishedAt
                                ? ` - ${t("runView.took", { time: took(row.startedAt, row.finishedAt) })}`
                                : ""}
                        </p>
                        <StatusChip status={row.status} />
                    </li>
                ))}
            </ul>
        </section>
    );
}
