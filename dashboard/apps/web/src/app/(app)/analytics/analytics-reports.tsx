"use client";

/**
 * Everything in Analytics past the overview: the filter bar, the section tabs,
 * and one panel per question - visits one by one, events and their properties,
 * funnels, journeys, goals, retention, revenue, and the site's own settings.
 *
 * Each panel asks for its own answer when it is opened (`/api/analytics/report`),
 * so the overview never waits on a funnel nobody looked at. What a reader may
 * change follows `level`, the same check every action makes on the server.
 */

import { AnalyticsSection } from "./analytics-section";
import { RejectionsCard } from "./rejections-card";
import Link from "next/link";
import * as core from "@polaris/core";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useConfirm } from "@/components/confirm-dialog";
import { CodeLine } from "@/components/json-view";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useDisplayFormat } from "@/components/display-format";
import { IgnoredTraffic } from "./ignored-traffic";
import { AlertSettingsCard } from "./alert-settings";
import { PaymentsCard } from "./payments-card";
import type { PaymentsReport } from "@/lib/analytics-revenue/service";
import { ShareLinksCard } from "./share-links";
import { TrackerOptionsCard } from "./tracker-options";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    ArrowDown,
    ArrowUp,
    ChevronDown,
    ChevronRight,
    Download,
    Filter,
    Plus,
    Trash2,
    X
} from "lucide-react";
import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useState,
    useTransition
} from "react";
import {
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    cn,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    Input,
    ScrollRow,
    Select,
    Skeleton,
    useOptimisticRemove
} from "@polaris/ui";
import * as polls from "./analytics-polls";
import {
    deleteAnalyticsReportAction,
    resetSiteDataAction,
    saveAnalyticsReportAction,
    setSiteRulesAction,
    type AnalyticsOverview,
    type AnalyticsReportAnswer,
    type AnalyticsReportRequest
} from "./actions";
import type { SiteLevel } from "./site-access";
import type { AnalyticsScope } from "./site-catalog";
import { REPORT_TABS, type AnalyticsTab } from "./analytics-tabs";
import { RankList } from "./analytics-sections";
import { SessionsPanel } from "./sessions-panel";
import { HeatmapsPanel } from "./heatmaps-panel";
import { ExperimentsPanel } from "./experiments-panel";
import { SurveysPanel } from "./surveys-panel";
import { grouped, money } from "./analytics-format";

function share(part: number, whole: number): string {
    return whole > 0 ? `${Math.round((part / whole) * 1000) / 10}%` : "-";
}

/** Whether a level allows `needed`; the screen's half of `allows` on the server. */
function may(level: SiteLevel, needed: SiteLevel): boolean {
    const rank = { view: 0, edit: 1, own: 2 } as const;
    return rank[level] >= rank[needed];
}

// --- the address: tab and filters ---------------------------------------------------

/** The filters live in the URL (`f`, JSON), so a narrowed view is a link. */
export function useFilterNav() {
    const params = useSearchParams();
    const pathname = usePathname();
    const router = useRouter();
    const raw = params.get("f") ?? "";
    const filters = useMemo(() => core.parseVisitFilters(raw), [raw]);
    const set = useCallback(
        (next: readonly core.VisitFilter[]) => {
            const search = new URLSearchParams(params.toString());
            if (next.length) search.set("f", JSON.stringify(next));
            else search.delete("f");
            router.replace(`${pathname}?${search.toString()}`, { scroll: false });
        },
        [params, router, pathname]
    );
    const add = useCallback(
        (dimension: core.VisitFilterDimension, value: string, negate = false) => {
            const parsed = core.visitFilterSchema.safeParse({ dimension, value, negate });
            if (!parsed.success) return;
            const rest = filters.filter(
                (one) => one.dimension !== dimension || one.value !== parsed.data.value
            );
            set([...rest, parsed.data].slice(-10));
        },
        [filters, set]
    );
    return { filters, filtersParam: filters.length ? JSON.stringify(filters) : "", set, add };
}

/** What a breakdown row calls when it is picked: narrow everything to it. */
export const FilterPick = createContext<
    ((dimension: core.VisitFilterDimension, value: string, negate?: boolean) => void) | null
>(null);
export const useFilterPick = () => useContext(FilterPick);

/** The breakdown each list answers, as the filter that narrows to one of its rows. */
export const BREAKDOWN_FILTER: Partial<Record<core.VisitDimension, core.VisitFilterDimension>> = {
    path: "path",
    entry: "path",
    exit: "path",
    referrer: "referrer",
    channel: "channel",
    campaign: "campaign",
    term: "term",
    content: "content",
    browser: "browser",
    browserVersion: "browserVersion",
    os: "os",
    osVersion: "osVersion",
    device: "device",
    country: "country",
    language: "language",
    screen: "screen",
    event: "event",
    ip: "ip"
};

/** The saved-report kinds, which share /analytics/reports. Every other section is in the rail. */
export function SectionTabs({ tab }: { tab: AnalyticsTab }) {
    const t = useTranslations("analytics");
    const params = useSearchParams();
    return (
        <ScrollRow className="no-scrollbar -mx-1 flex gap-1 border-b border-border px-1">
            {REPORT_TABS.map((value) => {
                const next = new URLSearchParams(params.toString());
                next.set("tab", value);
                const active = value === tab;
                return (
                    <Link
                        key={value}
                        href={`/analytics/reports?${next.toString()}`}
                        scroll={false}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                            "-mb-px shrink-0 border-b-2 px-2.5 py-1.5 text-sm transition-colors",
                            active
                                ? "border-primary font-medium text-foreground"
                                : "border-transparent text-muted-foreground hover:text-foreground"
                        )}
                    >
                        {t(`tabs.${value}` as NamespaceKey<"analytics">)}
                    </Link>
                );
            })}
        </ScrollRow>
    );
}

/** The change against the window before, as a signed share. */
export function Delta({
    current,
    previous,
    lowerIsBetter = false,
    year = false
}: {
    current: number | null;
    previous: number | null | undefined;
    lowerIsBetter?: boolean;
    /** Compared with the same window a year earlier rather than the one before. */
    year?: boolean;
}) {
    const t = useTranslations("analytics");
    if (current === null || previous === null || previous === undefined) return null;
    if (previous === 0)
        return current === 0 ? null : (
            <span className="text-xs text-muted-foreground">{t("compare.new")}</span>
        );
    const change = (current - previous) / previous;
    if (Math.abs(change) < 0.005)
        return <span className="text-xs text-muted-foreground">{t("compare.same")}</span>;
    const good = lowerIsBetter ? change < 0 : change > 0;
    const Icon = change > 0 ? ArrowUp : ArrowDown;
    return (
        <span
            className={cn(
                "inline-flex items-center gap-0.5 text-xs font-medium",
                good ? "text-success-ink" : "text-danger-ink"
            )}
            title={t(year ? "compare.hintYear" : "compare.hint")}
        >
            <Icon className="size-3 shrink-0" aria-hidden />
            {`${Math.round(Math.abs(change) * 100)}%`}
        </span>
    );
}

// --- the filter bar --------------------------------------------------------------

export function FilterBar({
    filters,
    set,
    data,
    scope,
    siteId,
    onSaved
}: {
    filters: readonly core.VisitFilter[];
    set: (next: readonly core.VisitFilter[]) => void;
    data: AnalyticsOverview | null;
    scope: AnalyticsScope;
    siteId: string;
    onSaved: () => void;
}) {
    const t = useTranslations("analytics");
    const [adding, setAdding] = useState(false);
    const [dimension, setDimension] = useState<core.VisitFilterDimension>("path");
    const [negate, setNegate] = useState(false);
    const [contains, setContains] = useState(false);
    const [value, setValue] = useState("");
    const [naming, setNaming] = useState(false);
    const [name, setName] = useState("");
    const [failure, setFailure] = useState<string | null>(null);
    const [saving, startSave] = useTransition();

    const candidate = core.visitFilterSchema.safeParse({ dimension, value, negate, contains });
    const valueProblem = value.trim() && !candidate.success ? t("filters.tooLong") : null;
    const segments = (data?.reports ?? []).filter((report) => report.kind === "segment");
    const canEdit = data ? may(data.level, "edit") : false;
    const nameOk = core.analyticsReportSchema.safeParse({
        kind: "segment",
        name,
        definition: { filters }
    }).success;

    const label = (one: core.VisitFilterDimension) =>
        t(`filters.dims.${one}` as NamespaceKey<"analytics">);

    return (
        <div className="flex flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Filter className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                {filters.length === 0 ? (
                    <span className="text-sm text-muted-foreground">{t("filters.none")}</span>
                ) : (
                    filters.map((filter, index) => (
                        <span
                            key={`${filter.dimension}:${filter.value}:${index}`}
                            className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border bg-muted/40 py-0.5 ps-2 pe-1 text-xs"
                        >
                            <span className="shrink-0 text-muted-foreground">
                                {label(filter.dimension)} {t(filterVerb(filter))}
                            </span>
                            <span className="min-w-0 truncate font-medium" title={filter.value}>
                                {filter.value}
                            </span>
                            <button
                                type="button"
                                className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
                                aria-label={t("filters.remove")}
                                title={t("filters.remove")}
                                onClick={() => set(filters.filter((_, at) => at !== index))}
                            >
                                <X className="size-3" aria-hidden />
                            </button>
                        </span>
                    ))
                )}
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setAdding((open) => !open)}
                    aria-expanded={adding}
                >
                    <Plus aria-hidden /> {t("filters.add")}
                </Button>
                {filters.length ? (
                    <Button size="sm" variant="ghost" onClick={() => set([])}>
                        {t("filters.clear")}
                    </Button>
                ) : null}
                {filters.length && canEdit && !naming ? (
                    <Button size="sm" variant="ghost" onClick={() => setNaming(true)}>
                        {t("filters.saveSegment")}
                    </Button>
                ) : null}
                {segments.map((segment) => (
                    <button
                        key={segment.id}
                        type="button"
                        className="max-w-[12rem] truncate rounded-md border border-dashed border-border px-2 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                        title={segment.name}
                        onClick={() => set((segment.definition as core.SegmentDefinition).filters)}
                    >
                        {segment.name}
                    </button>
                ))}
            </div>
            {adding ? (
                <form
                    className="flex flex-col gap-2 sm:flex-row sm:items-start"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!candidate.success) return;
                        set([...filters, candidate.data].slice(-10));
                        setValue("");
                        setAdding(false);
                    }}
                >
                    <Select
                        value={dimension}
                        aria-label={t("filters.dimension")}
                        className="h-8 sm:w-40"
                        options={core.VISIT_FILTER_DIMENSIONS.map((one) => ({
                            value: one,
                            label: label(one)
                        }))}
                        onValueChange={(next) => setDimension(next as core.VisitFilterDimension)}
                    />
                    <Select
                        value={filterVerb({ negate, contains })}
                        aria-label={t("filters.mode")}
                        className="h-8 sm:w-36"
                        options={FILTER_VERBS.map((verb) => ({ value: verb, label: t(verb) }))}
                        onValueChange={(next) => {
                            setNegate(next === "filters.isNot" || next === "filters.notContains");
                            setContains(
                                next === "filters.contains" || next === "filters.notContains"
                            );
                        }}
                    />
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <Input
                            value={value}
                            onChange={(event) => setValue(event.target.value)}
                            aria-label={t("filters.value")}
                            placeholder={dimension === "path" ? "/pricing" : t("filters.value")}
                            aria-invalid={valueProblem ? true : undefined}
                            className="h-8"
                        />
                        {valueProblem ? (
                            <span className="text-xs text-danger-ink">{valueProblem}</span>
                        ) : null}
                    </div>
                    <Button
                        type="submit"
                        size="sm"
                        aria-disabled={!candidate.success}
                        disabled={!candidate.success}
                    >
                        {t("filters.apply")}
                    </Button>
                </form>
            ) : null}
            {naming ? (
                <form
                    className="flex flex-col gap-2 sm:flex-row sm:items-center"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!nameOk) return;
                        startSave(async () => {
                            const result = await saveAnalyticsReportAction({
                                scopeType: scope,
                                scopeId: siteId,
                                report: { kind: "segment", name, definition: { filters } }
                            });
                            if (result.error) return setFailure(result.error);
                            setFailure(null);
                            setNaming(false);
                            setName("");
                            onSaved();
                        });
                    }}
                >
                    <Input
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        aria-label={t("reports.name")}
                        placeholder={t("reports.name")}
                        maxLength={80}
                        className="h-8 sm:w-64"
                    />
                    <div className="flex gap-2">
                        <Button
                            type="submit"
                            size="sm"
                            disabled={!nameOk || saving}
                            aria-disabled={!nameOk || saving}
                        >
                            {t("reports.save")}
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setNaming(false)}
                        >
                            {t("reports.cancel")}
                        </Button>
                    </div>
                </form>
            ) : null}
            {failure ? <p className="text-sm text-danger-ink">{failure}</p> : null}
            {data?.view.filtersIgnored ? (
                <p className="text-xs text-muted-foreground">{t("filters.ignoredLong")}</p>
            ) : null}
        </div>
    );
}

// --- one panel's answer -------------------------------------------------------------

/** How a filter compares, as the key of its words. */
export const FILTER_VERBS = [
    "filters.is",
    "filters.isNot",
    "filters.contains",
    "filters.notContains"
] as const;

export function filterVerb(filter: {
    negate?: boolean;
    contains?: boolean;
}): (typeof FILTER_VERBS)[number] {
    if (filter.contains) return filter.negate ? "filters.notContains" : "filters.contains";
    return filter.negate ? "filters.isNot" : "filters.is";
}

export interface PanelProps {
    data: AnalyticsOverview;
    scope: AnalyticsScope;
    siteId: string;
    filtersParam: string;
    onSaved: () => void;
}

export function useReport<K extends AnalyticsReportAnswer["kind"]>(
    props: PanelProps,
    request: AnalyticsReportRequest | null,
    /** Anything else that makes the answer stale, such as the saved goals changing. */
    nonce: string | number = ""
): {
    answer: Extract<AnalyticsReportAnswer, { kind: K }> | null;
    error: string | null;
    loading: boolean;
} {
    const [answer, setAnswer] = useState<AnalyticsReportAnswer | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const key = request ? JSON.stringify(request) : "";
    const { scope, siteId, filtersParam } = props;
    const range = props.data.range;
    useEffect(() => {
        if (!key) return;
        const controller = new AbortController();
        setLoading(true);
        polls
            .analyticsReport(
                { scopeType: scope, scopeId: siteId, range, filters: filtersParam, request: key },
                controller.signal
            )
            .then((result) => {
                if ("error" in result) {
                    setError(result.error);
                    setAnswer(null);
                } else {
                    setError(null);
                    setAnswer(result);
                }
            })
            .catch(() => {
                if (!controller.signal.aborted) setError(null);
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });
        return () => controller.abort();
    }, [key, scope, siteId, range, filtersParam, nonce]);
    return { answer: answer as Extract<AnalyticsReportAnswer, { kind: K }> | null, error, loading };
}

export function Rows({ count = 5 }: { count?: number }) {
    return (
        <div className="flex flex-col gap-2 py-1">
            {Array.from({ length: count }, (_, index) => (
                <Skeleton key={index} className="h-5 w-full" />
            ))}
        </div>
    );
}

export function Empty({ children }: { children: React.ReactNode }) {
    return <p className="px-2 py-6 text-center text-sm text-muted-foreground">{children}</p>;
}

export function Failure({ message }: { message: string | null }) {
    return message ? <p className="text-sm text-danger-ink">{message}</p> : null;
}

/** A bar list: the shape every ranked answer here takes. */
export function BarList({
    rows
}: {
    rows: readonly { key: string; label: React.ReactNode; value: number; note?: string }[];
}) {
    const top = rows.reduce((best, row) => Math.max(best, row.value), 0);
    return (
        <ul className="flex flex-col">
            {rows.map((row) => (
                <li key={row.key} className="relative flex items-center gap-3 py-1.5 text-sm">
                    <span
                        aria-hidden
                        className="absolute inset-y-0.5 start-0 rounded bg-primary/10"
                        style={{ width: `${row.value > 0 ? Math.max(2, (row.value / top) * 100) : 0}%` }}
                    />
                    <span className="relative min-w-0 flex-1 truncate ps-2">{row.label}</span>
                    {row.note ? (
                        <span className="relative shrink-0 text-xs text-muted-foreground tabular-nums">
                            {row.note}
                        </span>
                    ) : null}
                    <span className="relative shrink-0 pe-2 tabular-nums">
                        {grouped(row.value)}
                    </span>
                </li>
            ))}
        </ul>
    );
}

export function ReportPanel(props: PanelProps & { tab: Exclude<AnalyticsTab, "overview"> }) {
    switch (props.tab) {
        case "sessions":
            return <SessionsPanel {...props} />;
        case "heatmaps":
            return <HeatmapsPanel {...props} />;
        case "events":
            return <EventsPanel {...props} />;
        case "funnels":
            return <FunnelsPanel {...props} />;
        case "journeys":
            return <JourneysPanel {...props} />;
        case "goals":
            return <GoalsPanel {...props} />;
        case "experiments":
            return <ExperimentsPanel {...props} />;
        case "surveys":
            return <SurveysPanel {...props} />;
        case "retention":
            return <RetentionPanel {...props} />;
        case "revenue":
            return <RevenuePanel {...props} />;
        case "site":
            return <SitePanel {...props} />;
        default:
            return null;
    }
}

// --- events ------------------------------------------------------------------------

function EventsPanel(props: PanelProps) {
    const t = useTranslations("analytics");
    const [chosen, setChosen] = useState<string | null>(null);
    const properties = useReport<"properties">(
        props,
        chosen ? { kind: "properties", name: chosen } : null
    );
    const byKey = useMemo(() => {
        const map = new Map<string, { key: string; label: string; value: number }[]>();
        for (const row of properties.answer?.rows ?? []) {
            const list = map.get(row.key) ?? [];
            if (list.length < 10)
                list.push({ key: `${row.key}=${row.value}`, label: row.value, value: row.events });
            map.set(row.key, list);
        }
        return [...map];
    }, [properties.answer]);

    return (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card>
                <CardHeader>
                    <CardTitle className="text-sm">{t("events.title")}</CardTitle>
                </CardHeader>
                <CardBody>
                    <RankList
                        props={props}
                        dimension="event"
                        empty={t("events.none")}
                        onPick={setChosen}
                        picked={chosen}
                    />
                </CardBody>
            </Card>
            <Card>
                <CardHeader>
                    <CardTitle className="min-w-0 truncate text-sm">
                        {chosen
                            ? t("events.propertiesOf", { name: chosen })
                            : t("events.properties")}
                    </CardTitle>
                </CardHeader>
                <CardBody className="flex flex-col gap-4">
                    <Failure message={properties.error} />
                    {!chosen ? (
                        <Empty>{t("events.pick")}</Empty>
                    ) : !properties.answer ? (
                        <Rows />
                    ) : byKey.length === 0 ? (
                        <Empty>{t("events.noProperties")}</Empty>
                    ) : (
                        byKey.map(([key, rows]) => (
                            <div key={key} className="flex flex-col gap-1">
                                <span className="font-mono text-xs text-muted-foreground">
                                    {key}
                                </span>
                                <BarList rows={rows} />
                            </div>
                        ))
                    )}
                </CardBody>
            </Card>
        </div>
    );
}

// --- matches: one step, one goal ------------------------------------------------------

export function MatchFields({
    match,
    onChange,
    label
}: {
    match: { type: "path" | "event"; value: string };
    onChange: (next: { type: "path" | "event"; value: string }) => void;
    label: string;
}) {
    const t = useTranslations("analytics");
    const parsed = core.visitMatchSchema.safeParse(match);
    const problem =
        match.value.trim() && !parsed.success
            ? match.type === "path"
                ? t("reports.pathHint")
                : t("filters.tooLong")
            : null;
    return (
        <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-start sm:gap-2">
            <Select
                value={match.type}
                aria-label={t("reports.stepKind")}
                className="h-8 sm:w-28"
                options={[
                    { value: "path", label: t("reports.page") },
                    { value: "event", label: t("reports.event") }
                ]}
                onValueChange={(next) => onChange({ ...match, type: next as "path" | "event" })}
            />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
                <Input
                    value={match.value}
                    onChange={(event) => onChange({ ...match, value: event.target.value })}
                    aria-label={label}
                    placeholder={match.type === "path" ? "/checkout*" : "signup"}
                    aria-invalid={problem ? true : undefined}
                    className="h-8"
                />
                {problem ? <span className="text-xs text-danger-ink">{problem}</span> : null}
            </div>
        </div>
    );
}

/** Saved reports of one kind: load one, or delete it. */
export function SavedList({
    props,
    kind,
    onLoad
}: {
    props: PanelProps;
    kind: core.AnalyticsReportKind;
    onLoad: (definition: unknown) => void;
}) {
    const t = useTranslations("analytics");
    const [confirm, confirmDialog] = useConfirm();
    const [failure, setFailure] = useState<string | null>(null);
    const removal = useOptimisticRemove(props.data.reports, (report) => report.id);
    const saved = removal.items.filter((report) => report.kind === kind);
    const canEdit = may(props.data.level, "edit");
    if (saved.length === 0) return null;
    return (
        <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">{t("reports.saved")}</span>
            <div className="flex flex-wrap gap-1.5">
                {saved.map((report) => (
                    <span
                        key={report.id}
                        className="inline-flex max-w-full items-center gap-1 rounded-md border border-border ps-2 pe-1 text-xs"
                    >
                        <button
                            type="button"
                            className="min-w-0 truncate py-1 hover:underline"
                            title={report.name}
                            onClick={() => onLoad(report.definition)}
                        >
                            {report.name}
                        </button>
                        {canEdit ? (
                            <button
                                type="button"
                                className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-danger-ink"
                                aria-label={t("reports.delete")}
                                title={t("reports.delete")}
                                onClick={async () => {
                                    const ok = await confirm({
                                        title: t("reports.deleteTitle", { name: report.name }),
                                        confirmLabel: t("reports.delete"),
                                        danger: true
                                    });
                                    if (!ok) return;
                                    void removal.remove(
                                        report.id,
                                        () =>
                                            deleteAnalyticsReportAction({
                                                scopeType: props.scope,
                                                scopeId: props.siteId,
                                                id: report.id
                                            }),
                                        { onRefused: setFailure, onRemoved: () => props.onSaved() }
                                    );
                                }}
                            >
                                <Trash2 className="size-3" aria-hidden />
                            </button>
                        ) : null}
                    </span>
                ))}
            </div>
            <Failure message={failure} />
            {confirmDialog}
        </div>
    );
}

/** Name the report on screen and keep it. Only offered to whoever may edit the site. */
export function SaveForm({
    props,
    report
}: {
    props: PanelProps;
    report: { kind: core.AnalyticsReportKind; definition: unknown };
}) {
    const t = useTranslations("analytics");
    const [name, setName] = useState("");
    const [failure, setFailure] = useState<string | null>(null);
    const [saving, startSave] = useTransition();
    if (!may(props.data.level, "edit")) return null;
    const ok = core.analyticsReportSchema.safeParse({ ...report, name }).success;
    return (
        <form
            className="flex flex-col gap-2 sm:flex-row sm:items-center"
            onSubmit={(event) => {
                event.preventDefault();
                if (!ok) return;
                startSave(async () => {
                    const result = await saveAnalyticsReportAction({
                        scopeType: props.scope,
                        scopeId: props.siteId,
                        report: { ...report, name }
                    });
                    if (result.error) return setFailure(result.error);
                    setFailure(null);
                    setName("");
                    props.onSaved();
                });
            }}
        >
            <Input
                value={name}
                onChange={(event) => setName(event.target.value)}
                aria-label={t("reports.name")}
                placeholder={t("reports.name")}
                maxLength={80}
                className="h-8 sm:w-64"
            />
            <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={!ok || saving}
                aria-disabled={!ok || saving}
            >
                {t("reports.save")}
            </Button>
            <Failure message={failure} />
        </form>
    );
}

// --- funnels -----------------------------------------------------------------------

function FunnelsPanel(props: PanelProps) {
    const t = useTranslations("analytics");
    const [steps, setSteps] = useState<{ type: "path" | "event"; value: string }[]>([
        { type: "path", value: "/" },
        { type: "path", value: "" }
    ]);
    const [windowText, setWindowText] = useState("60");
    const [asked, setAsked] = useState<core.FunnelDefinition | null>(null);
    const definition = core.funnelDefinitionSchema.safeParse({
        steps,
        windowMinutes: Number(windowText)
    });
    const windowProblem =
        windowText &&
        !core.funnelDefinitionSchema.shape.windowMinutes.safeParse(Number(windowText)).success;
    const { answer, error, loading } = useReport<"funnel">(
        props,
        asked ? { kind: "funnel", definition: asked } : null
    );
    const first = answer?.steps[0]?.visitors ?? 0;

    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-sm">{t("funnels.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">{t("funnels.intro")}</p>
                <SavedList
                    props={props}
                    kind="funnel"
                    onLoad={(saved) => {
                        const parsed = core.funnelDefinitionSchema.safeParse(saved);
                        if (!parsed.success) return;
                        setSteps(parsed.data.steps);
                        setWindowText(String(parsed.data.windowMinutes));
                        setAsked(parsed.data);
                    }}
                />
                <ol className="flex flex-col gap-2">
                    {steps.map((step, index) => (
                        <li key={index} className="flex items-start gap-2">
                            <span className="mt-1.5 w-5 shrink-0 text-end text-xs text-muted-foreground tabular-nums">
                                {index + 1}
                            </span>
                            <MatchFields
                                match={step}
                                label={t("funnels.step", { n: String(index + 1) })}
                                onChange={(next) =>
                                    setSteps(steps.map((one, at) => (at === index ? next : one)))
                                }
                            />
                            <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={t("funnels.removeStep")}
                                title={t("funnels.removeStep")}
                                disabled={steps.length <= 2}
                                onClick={() => setSteps(steps.filter((_, at) => at !== index))}
                            >
                                <X aria-hidden />
                            </Button>
                        </li>
                    ))}
                </ol>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={steps.length >= 8}
                        onClick={() => setSteps([...steps, { type: "path", value: "" }])}
                    >
                        <Plus aria-hidden /> {t("funnels.addStep")}
                    </Button>
                    <label className="flex items-center gap-2 text-sm">
                        <span className="text-muted-foreground">{t("funnels.window")}</span>
                        <Input
                            value={windowText}
                            inputMode="numeric"
                            onChange={(event) =>
                                setWindowText(event.target.value.replace(/\D/g, "").slice(0, 5))
                            }
                            aria-invalid={windowProblem ? true : undefined}
                            className="h-8 w-20"
                        />
                        <span className="text-muted-foreground">{t("funnels.minutes")}</span>
                    </label>
                    <Button
                        size="sm"
                        className="sm:ms-auto"
                        disabled={!definition.success}
                        aria-disabled={!definition.success}
                        onClick={() => definition.success && setAsked(definition.data)}
                    >
                        {t("reports.run")}
                    </Button>
                </div>
                {windowProblem ? (
                    <span className="text-xs text-danger-ink">{t("funnels.windowHint")}</span>
                ) : null}
                <Failure message={error} />
                {loading && !answer ? <Rows count={3} /> : null}
                {answer ? (
                    <ol className="flex flex-col gap-2">
                        {answer.steps.map((step, index) => {
                            const prior =
                                index === 0 ? step.visitors : answer.steps[index - 1]!.visitors;
                            return (
                                <li key={index} className="flex flex-col gap-1">
                                    <div className="flex min-w-0 items-center gap-2 text-sm">
                                        <span
                                            className="min-w-0 flex-1 truncate"
                                            title={step.step.value}
                                        >
                                            {index + 1}.{" "}
                                            {step.step.type === "event"
                                                ? `${t("reports.event")}: `
                                                : ""}
                                            {step.step.value}
                                        </span>
                                        <span className="shrink-0 tabular-nums">
                                            {grouped(step.visitors)}
                                        </span>
                                        <span className="w-14 shrink-0 text-end text-xs text-muted-foreground tabular-nums">
                                            {share(step.visitors, first)}
                                        </span>
                                    </div>
                                    <div className="h-2 overflow-hidden rounded bg-muted">
                                        <div
                                            className="h-full rounded bg-primary"
                                            style={{
                                                width: `${first > 0 ? (step.visitors / first) * 100 : 0}%`
                                            }}
                                        />
                                    </div>
                                    {index > 0 && prior > step.visitors ? (
                                        <span className="text-xs text-muted-foreground">
                                            {t("funnels.dropped", {
                                                count: grouped(prior - step.visitors),
                                                share: share(prior - step.visitors, prior)
                                            })}
                                        </span>
                                    ) : null}
                                </li>
                            );
                        })}
                    </ol>
                ) : null}
                {asked ? (
                    <SaveForm props={props} report={{ kind: "funnel", definition: asked }} />
                ) : null}
            </CardBody>
        </Card>
    );
}

// --- journeys ----------------------------------------------------------------------

function JourneysPanel(props: PanelProps) {
    const t = useTranslations("analytics");
    const [steps, setSteps] = useState("4");
    const [start, setStart] = useState("");
    const [asked, setAsked] = useState<core.JourneyDefinition>({ steps: 4 });
    const definition = core.journeyDefinitionSchema.safeParse({
        steps: Number(steps),
        start: start.trim() || undefined
    });
    const { answer, error, loading } = useReport<"journey">(props, {
        kind: "journey",
        definition: asked
    });

    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-sm">{t("journeys.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">{t("journeys.intro")}</p>
                <SavedList
                    props={props}
                    kind="journey"
                    onLoad={(saved) => {
                        const parsed = core.journeyDefinitionSchema.safeParse(saved);
                        if (!parsed.success) return;
                        setSteps(String(parsed.data.steps));
                        setStart(parsed.data.start ?? "");
                        setAsked(parsed.data);
                    }}
                />
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Select
                        value={steps}
                        aria-label={t("journeys.steps")}
                        className="h-8 sm:w-36"
                        options={[2, 3, 4, 5, 6, 7].map((n) => ({
                            value: String(n),
                            label: t("journeys.stepCount", { count: String(n) })
                        }))}
                        onValueChange={setSteps}
                    />
                    <Input
                        value={start}
                        onChange={(event) => setStart(event.target.value)}
                        aria-label={t("journeys.start")}
                        placeholder={t("journeys.start")}
                        maxLength={240}
                        className="h-8 sm:w-64"
                    />
                    <Button
                        size="sm"
                        disabled={!definition.success}
                        aria-disabled={!definition.success}
                        onClick={() => definition.success && setAsked(definition.data)}
                    >
                        {t("reports.run")}
                    </Button>
                </div>
                <Failure message={error} />
                {!answer && loading ? (
                    <Rows />
                ) : !answer || answer.rows.length === 0 ? (
                    <Empty>{t("journeys.none")}</Empty>
                ) : (
                    <BarList
                        rows={answer.rows.map((row) => ({
                            key: row.paths.join("\u0000"),
                            value: row.visits,
                            label: (
                                <span
                                    className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1"
                                    title={row.paths.join(" > ")}
                                >
                                    {row.paths.map((path, index) => (
                                        <span
                                            key={index}
                                            className="inline-flex min-w-0 items-center gap-1"
                                        >
                                            {index > 0 ? (
                                                <ChevronRight
                                                    className="size-3 shrink-0 text-muted-foreground"
                                                    aria-hidden
                                                />
                                            ) : null}
                                            <span className="min-w-0 truncate">{path}</span>
                                        </span>
                                    ))}
                                </span>
                            )
                        }))}
                    />
                )}
                <SaveForm props={props} report={{ kind: "journey", definition: asked }} />
            </CardBody>
        </Card>
    );
}

// --- goals ---------------------------------------------------------------------------

function GoalsPanel(props: PanelProps) {
    const t = useTranslations("analytics");
    const [goal, setGoal] = useState<{ type: "path" | "event"; value: string }>({
        type: "event",
        value: ""
    });
    const [name, setName] = useState("");
    const [failure, setFailure] = useState<string | null>(null);
    const [saving, startSave] = useTransition();
    const { answer, error, loading } = useReport<"goals">(
        props,
        { kind: "goals" },
        props.data.reports
            .filter((report) => report.kind === "goal")
            .map((report) => `${report.id}:${report.updatedAt}`)
            .join(",")
    );
    const ok = core.analyticsReportSchema.safeParse({
        kind: "goal",
        name,
        definition: goal
    }).success;
    const canEdit = may(props.data.level, "edit");
    const removal = useOptimisticRemove(answer?.results ?? [], (result) => result.id);
    const [confirm, confirmDialog] = useConfirm();

    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-sm">{t("goals.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">{t("goals.intro")}</p>
                <Failure message={error ?? failure} />
                {!answer && loading ? (
                    <Rows count={3} />
                ) : !answer || removal.among(answer.results).length === 0 ? (
                    <Empty>{t("goals.none")}</Empty>
                ) : (
                    <ul className="flex flex-col divide-y divide-border">
                        {removal.among(answer.results).map((result) => (
                            <li
                                key={result.id}
                                className="flex min-w-0 items-center gap-3 py-2 text-sm"
                            >
                                <div className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate font-medium" title={result.name}>
                                        {result.name}
                                    </span>
                                    <span
                                        className="truncate text-xs text-muted-foreground"
                                        title={result.goal.value}
                                    >
                                        {result.goal.type === "event"
                                            ? t("reports.event")
                                            : t("reports.page")}
                                        : {result.goal.value}
                                    </span>
                                </div>
                                <span className="shrink-0 tabular-nums">
                                    {grouped(result.visitors)}
                                </span>
                                <span className="w-14 shrink-0 text-end text-xs font-medium tabular-nums">
                                    {share(result.visitors, answer.total)}
                                </span>
                                {canEdit ? (
                                    <Button
                                        size="icon-sm"
                                        variant="ghost"
                                        aria-label={t("reports.delete")}
                                        title={t("reports.delete")}
                                        onClick={async () => {
                                            const yes = await confirm({
                                                title: t("reports.deleteTitle", {
                                                    name: result.name
                                                }),
                                                confirmLabel: t("reports.delete"),
                                                danger: true
                                            });
                                            if (!yes) return;
                                            void removal.remove(
                                                result.id,
                                                () =>
                                                    deleteAnalyticsReportAction({
                                                        scopeType: props.scope,
                                                        scopeId: props.siteId,
                                                        id: result.id
                                                    }),
                                                { onRefused: setFailure, onRemoved: () => props.onSaved() }
                                            );
                                        }}
                                    >
                                        <Trash2 aria-hidden />
                                    </Button>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
                {canEdit ? (
                    <form
                        className="flex flex-col gap-2 border-t border-border pt-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (!ok) return;
                            startSave(async () => {
                                const result = await saveAnalyticsReportAction({
                                    scopeType: props.scope,
                                    scopeId: props.siteId,
                                    report: { kind: "goal", name, definition: goal }
                                });
                                if (result.error) return setFailure(result.error);
                                setFailure(null);
                                setName("");
                                setGoal({ type: goal.type, value: "" });
                                props.onSaved();
                            });
                        }}
                    >
                        <span className="text-xs font-medium text-muted-foreground">
                            {t("goals.add")}
                        </span>
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                            <Input
                                value={name}
                                onChange={(event) => setName(event.target.value)}
                                aria-label={t("reports.name")}
                                placeholder={t("reports.name")}
                                maxLength={80}
                                className="h-8 sm:w-48"
                            />
                            <MatchFields
                                match={goal}
                                onChange={setGoal}
                                label={t("goals.target")}
                            />
                            <Button
                                type="submit"
                                size="sm"
                                disabled={!ok || saving}
                                aria-disabled={!ok || saving}
                            >
                                {t("reports.save")}
                            </Button>
                        </div>
                    </form>
                ) : null}
                {confirmDialog}
            </CardBody>
        </Card>
    );
}

// --- retention -----------------------------------------------------------------------

function RetentionPanel(props: PanelProps) {
    const t = useTranslations("analytics");
    const format = useDisplayFormat();
    const { answer, error, loading } = useReport<"retention">(props, { kind: "retention" });
    const grid = useMemo(() => {
        const cohorts = new Map<number, Map<number, number>>();
        for (const cell of answer?.cells ?? []) {
            const row = cohorts.get(cell.cohort) ?? new Map<number, number>();
            row.set(cell.offset, cell.visitors);
            cohorts.set(cell.cohort, row);
        }
        const width = Math.min(
            15,
            1 + Math.max(0, ...(answer?.cells ?? []).map((cell) => cell.offset))
        );
        return { rows: [...cohorts].sort((a, b) => a[0] - b[0]), width };
    }, [answer]);

    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-sm">{t("retention.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                <p className="text-sm text-muted-foreground">{t("retention.intro")}</p>
                <Failure message={error} />
                {!answer && loading ? (
                    <Rows />
                ) : grid.rows.length === 0 ? (
                    <Empty>{t("retention.none")}</Empty>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-max min-w-full border-separate border-spacing-0.5 text-xs">
                            <thead>
                                <tr>
                                    <th className="sticky start-0 z-[1] bg-card px-2 py-1 text-start font-medium text-muted-foreground">
                                        {t("retention.cohort")}
                                    </th>
                                    <th className="px-2 py-1 text-end font-medium text-muted-foreground">
                                        {t("retention.people")}
                                    </th>
                                    {Array.from({ length: grid.width }, (_, day) => (
                                        <th
                                            key={day}
                                            className="px-2 py-1 text-end font-medium text-muted-foreground"
                                        >
                                            {t("retention.day", { n: String(day) })}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {grid.rows.map(([cohort, row]) => {
                                    const size = row.get(0) ?? 0;
                                    return (
                                        <tr key={cohort}>
                                            <td className="sticky start-0 z-[1] bg-card whitespace-nowrap px-2 py-1">
                                                {format.date(cohort)}
                                            </td>
                                            <td className="px-2 py-1 text-end tabular-nums">
                                                {grouped(size)}
                                            </td>
                                            {Array.from({ length: grid.width }, (_, day) => {
                                                const value = row.get(day);
                                                const ratio = value && size ? value / size : 0;
                                                return (
                                                    <td
                                                        key={day}
                                                        className="rounded px-2 py-1 text-end tabular-nums"
                                                        style={{
                                                            background: value
                                                                ? `color-mix(in oklab, var(--color-primary) ${Math.round(ratio * 60) + 8}%, transparent)`
                                                                : undefined
                                                        }}
                                                        title={
                                                            value
                                                                ? `${grouped(value)} (${share(value, size)})`
                                                                : undefined
                                                        }
                                                    >
                                                        {value ? share(value, size) : ""}
                                                    </td>
                                                );
                                            })}
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </CardBody>
        </Card>
    );
}

// --- revenue -------------------------------------------------------------------------

/** What the connected Stripe account took in the window, and what its subscriptions bring. */
function StripeRevenue({ paid, filtered }: { paid: PaymentsReport; filtered: boolean }) {
    const { numberLocale } = useDisplayFormat();
    const t = useTranslations("analytics");
    const tile = "flex min-w-0 flex-col gap-0.5 rounded-md border border-border p-3";
    const amount = "truncate text-xl font-semibold tabular-nums";
    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-sm">{t("payments.reportTitle")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                {paid.source.problem ? (
                    <p role="alert" className="text-sm text-danger">
                        {t(`payments.problems.${paid.source.problem}` as NamespaceKey<"analytics">)}
                    </p>
                ) : null}
                {paid.totals.length === 0 ? (
                    <Empty>{t(paid.source.lastSyncAt ? "revenue.none" : "payments.firstRead")}</Empty>
                ) : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        {paid.totals.map((row) => (
                            <div key={row.currency} className={tile}>
                                <span className="text-xs text-muted-foreground">
                                    {t("payments.received", { currency: row.currency })}
                                </span>
                                <span className={amount}>
                                    {money(numberLocale, row.total, row.currency)}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {t("payments.count", { count: row.payments })}
                                    {Number(row.refunded) > 0
                                        ? ` · ${t("payments.refunded", { amount: money(numberLocale, row.refunded, row.currency) })}`
                                        : null}
                                </span>
                            </div>
                        ))}
                    </div>
                )}
                {paid.recurring.length > 0 ? (
                    <div className="flex flex-col gap-2">
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            {paid.recurring.map((row) => (
                                <div key={row.currency} className={tile}>
                                    <span className="text-xs text-muted-foreground">
                                        {t("payments.monthly", { currency: row.currency })}
                                    </span>
                                    <span className={amount}>
                                        {money(numberLocale, row.amount, row.currency)}
                                    </span>
                                    <span className="text-xs text-muted-foreground">
                                        {t("payments.subscribers", { count: row.subscribers })}
                                    </span>
                                </div>
                            ))}
                        </div>
                        <p className="text-xs text-muted-foreground">{t("payments.monthlyHint")}</p>
                    </div>
                ) : null}
                {filtered || paid.source.reading ? (
                    <p className="text-xs text-muted-foreground">
                        {[
                            filtered ? t("payments.unfiltered") : "",
                            paid.source.reading ? t("payments.readingNote") : ""
                        ]
                            .filter(Boolean)
                            .join(" ")}
                    </p>
                ) : null}
            </CardBody>
        </Card>
    );
}

function RevenuePanel(props: PanelProps) {
    const numberLocale = useDisplayFormat().numberLocale;
    const t = useTranslations("analytics");
    const { answer, error, loading } = useReport<"revenue">(props, { kind: "revenue" });
    const paid = answer?.payments ?? null;
    const events = (
        <Card>
            <CardHeader>
                <CardTitle className="text-sm">{t("revenue.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">{t("revenue.intro")}</p>
                <Failure message={error} />
                {!answer && loading ? (
                    <Rows count={3} />
                ) : !answer || answer.report.totals.length === 0 ? (
                    <Empty>{t("revenue.none")}</Empty>
                ) : (
                    <>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            {answer.report.totals.map((row) => (
                                <div
                                    key={row.currency}
                                    className="flex flex-col gap-0.5 rounded-md border border-border p-3"
                                >
                                    <span className="text-xs text-muted-foreground">
                                        {row.currency || t("revenue.noCurrency")}
                                    </span>
                                    <span className="truncate text-xl font-semibold tabular-nums">
                                        {money(numberLocale, row.total, row.currency)}
                                    </span>
                                    <span className="text-xs text-muted-foreground">
                                        {t("revenue.counts", {
                                            events: grouped(row.events),
                                            visitors: grouped(row.visitors)
                                        })}
                                    </span>
                                </div>
                            ))}
                        </div>
                        <BarList
                            rows={answer.report.byEvent.map((row) => ({
                                key: `${row.name}:${row.currency}`,
                                value: row.events,
                                note: money(numberLocale, row.total, row.currency),
                                label: <span title={row.name}>{row.name}</span>
                            }))}
                        />
                    </>
                )}
            </CardBody>
        </Card>
    );
    if (!paid) return events;
    return (
        <div className="flex flex-col gap-4">
            <StripeRevenue paid={paid} filtered={Boolean(props.filtersParam)} />
            {/* A shop that only uses Stripe has no use for an empty second card. */}
            {answer && answer.report.totals.length > 0 ? events : null}
        </div>
    );
}

// --- the site itself ---------------------------------------------------------------

function SitePanel(props: PanelProps) {
    const t = useTranslations("analytics");
    const rules = props.data.site.rules;
    const [failure, setFailure] = useState<string | null>(null);
    const [confirm, confirmDialog] = useConfirm();
    const canEdit = may(props.data.level, "edit");
    const exportQuery = new URLSearchParams({
        scopeType: props.scope,
        scopeId: props.siteId,
        range: props.data.range,
        ...(props.filtersParam ? { filters: props.filtersParam } : {})
    }).toString();
    const exportHref = (format: "csv" | "json" | "xlsx") =>
        `/api/analytics/export?${exportQuery}&format=${format}`;

    return (
        <div className="flex flex-col gap-6">
            <AnalyticsSection title={t("groups.collection")}>
                <IgnoredTraffic
                    rules={rules}
                    canEdit={canEdit}
                    save={async (next) => {
                        const result = await setSiteRulesAction({
                            scopeType: props.scope,
                            scopeId: props.siteId,
                            rules: next
                        });
                        if (result.error) return result.error;
                        props.onSaved();
                        return null;
                    }}
                />

                <TrackerOptionsCard scope={props.scope} siteId={props.siteId} canEdit={canEdit} />

                <RejectionsCard scope={props.scope} siteId={props.siteId} />
            </AnalyticsSection>

            <AnalyticsSection title={t("groups.alerts")}>
                <AlertSettingsCard scope={props.scope} siteId={props.siteId} />

                {may(props.data.level, "own") && (
                    <ShareLinksCard scope={props.scope} siteId={props.siteId} />
                )}
            </AnalyticsSection>

            {may(props.data.level, "own") ? (
                <AnalyticsSection title={t("groups.payments")}>
                    <PaymentsCard scope={props.scope} siteId={props.siteId} />
                </AnalyticsSection>
            ) : null}

            <AnalyticsSection title={t("groups.data")}>
                <Card>
                    <CardHeader>
                        <CardTitle className="text-sm">{t("site.dataTitle")}</CardTitle>
                    </CardHeader>
                    <CardBody className="flex flex-col gap-3">
                        {props.data.canExport ? (
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <p className="text-sm text-muted-foreground">
                                    {t("site.exportHint")}
                                </p>
                                {/* Plain anchors, never a router Link: a prefetch would start the download. */}
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="shrink-0 self-start"
                                        >
                                            <Download aria-hidden /> {t("site.export")}
                                            <ChevronDown aria-hidden />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="w-52">
                                        {(
                                            [
                                                ["csv", "site.exportCsv"],
                                                ["json", "site.exportJson"],
                                                ["xlsx", "site.exportXlsx"]
                                            ] as const
                                        ).map(([format, label]) => (
                                            <DropdownMenuItem key={format} asChild>
                                                <a
                                                    href={exportHref(format)}
                                                    download
                                                    className="no-underline"
                                                >
                                                    {t(label)}
                                                </a>
                                            </DropdownMenuItem>
                                        ))}
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem asChild>
                                            <a
                                                href={`/analytics/report?${exportQuery}`}
                                                target="_blank"
                                                rel="noopener"
                                                className="no-underline"
                                            >
                                                {t("site.exportPdf")}
                                            </a>
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </div>
                        ) : null}
                        {canEdit ? (
                            <div className="flex flex-col gap-2 border-t border-border pt-3 sm:flex-row sm:items-center sm:justify-between">
                                <p className="text-sm text-muted-foreground">
                                    {t("site.resetHint")}
                                </p>
                                <Button
                                    size="sm"
                                    variant="danger"
                                    className="shrink-0 self-start"
                                    onClick={async () => {
                                        const yes = await confirm({
                                            title: t("site.resetTitle", {
                                                name: props.data.site.name
                                            }),
                                            description: t("site.resetBody"),
                                            confirmLabel: t("site.reset"),
                                            danger: true
                                        });
                                        if (!yes) return;
                                        const result = await resetSiteDataAction({
                                            scopeType: props.scope,
                                            scopeId: props.siteId
                                        });
                                        if (result.error) return setFailure(result.error);
                                        props.onSaved();
                                    }}
                                >
                                    <Trash2 aria-hidden /> {t("site.reset")}
                                </Button>
                            </div>
                        ) : null}
                        <Failure message={failure} />
                    </CardBody>
                </Card>

                <Card>
                    <CardHeader>
                        <CardTitle className="text-sm">{t("site.trackerTitle")}</CardTitle>
                    </CardHeader>
                    <CardBody className="flex flex-col gap-2 text-sm">
                        {(
                            [
                                ['polaris.event("signup", { plan: "pro" })', "site.apiEvent"],
                                [
                                    'polaris.event("purchase", { revenue: 19.9, currency: "EUR" })',
                                    "site.apiRevenue"
                                ],
                                [
                                    'polaris.experiment("checkout", "green")',
                                    "site.apiExperiment"
                                ],
                                [
                                    'polaris.identify("user-42", { plan: "pro" })',
                                    "site.apiIdentify"
                                ],
                                [
                                    '<button data-polaris-event="signup" data-polaris-event-plan="pro">',
                                    "site.apiAttr"
                                ],
                                ['data-outbound="true"', "site.apiOutbound"],
                                ['data-domains="example.com"', "site.apiDomains"],
                                ['data-do-not-track="true"', "site.apiDnt"],
                                ['data-exclude-search="true"', "site.apiSearch"],
                                ['data-before-send="beforeSend"', "site.apiBefore"],
                                ['localStorage.setItem("polaris.disabled", "1")', "site.apiOptOut"],
                                ["?polaris-ignore=on", "site.apiOptOutLink"]
                            ] as const
                        ).map(([code, key]) => (
                            <div key={key} className="flex min-w-0 flex-col gap-0.5">
                                <CodeLine
                                    value={code}
                                    // A tag is HTML. A lone attribute has no tag for the HTML
                                    // grammar to find it in, so it is painted as the
                                    // script grammar paints a name and its quoted value.
                                    language={code.startsWith("<") ? "html" : "javascript"}
                                    className="max-w-full overflow-x-auto whitespace-nowrap rounded bg-muted px-1.5 py-0.5 text-xs"
                                />
                                <span className="text-xs text-muted-foreground">
                                    {t(key as NamespaceKey<"analytics">)}
                                </span>
                            </div>
                        ))}
                    </CardBody>
                </Card>
            </AnalyticsSection>
            {confirmDialog}
        </div>
    );
}
