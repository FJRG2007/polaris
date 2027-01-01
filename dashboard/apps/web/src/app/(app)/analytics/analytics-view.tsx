"use client";

/**
 * The analytics screen.
 *
 * Ordered by what somebody actually came here to find out: how many people, then the
 * shape of it over time, then where they came from and what they read, then who is
 * here right now. Setup sits at the bottom, because it is read once and the numbers
 * are read every day.
 *
 * Every figure names what it is measuring rather than leaving it to be assumed. A
 * bounce rate with no definition, or a "visitors" number that silently means
 * something different over a week than over a day, is the reason people stop
 * believing an analytics page - so the ones here say so where it matters.
 */

import Link from "next/link";
import { useAppUrl } from "@/components/app-url";
import { CodeView } from "@/components/json-view";
import { useDisplayFormat } from "@/components/display-format";
import { ShareDialog } from "@/components/access/share-dialog";
import { useCallback, useEffect, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { HeaderPortal, type HeaderScope } from "@/components/header-portal";
import {
    ANALYTICS_SCOPES,
    scopeNeedsTarget,
    type AnalyticsScope,
    type SiteOption
} from "./site-catalog";
import {
    type VisitDimension,
    type VisitRange,
    type VisitRow
} from "@polaris/core";
import {
    Activity,
    Check,
    Copy,
    Globe,
    MonitorSmartphone,
    RefreshCw,
    Share2,
    ShieldCheck,
    TrendingUp
} from "lucide-react";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    cn,
    CountryFlag,
    Input,
    ScrollRow,
    Select,
    Skeleton,
    Switch,
    TimeSeriesChart
} from "@polaris/ui";
import {
    rotateTrackerKeyAction,
    setAnalyticsSettingsAction,
    setTrackerEnabledAction,
    type AnalyticsOverview
} from "./actions";
import * as polls from "./analytics-polls";
import { AnalyticsSection } from "./analytics-section";
import { ClientMark } from "./client-mark";
import { trafficExcerpt } from "@/lib/polar/excerpt";
import { AskPolarButton } from "@/components/polar/ask-polar-button";
import { AnalyticsGuideLink } from "./guide-link";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    BREAKDOWN_FILTER,
    Delta,
    FilterBar,
    FilterPick,
    ReportPanel,
    SectionTabs,
    useFilterNav,
    useFilterPick
} from "./analytics-reports";
import { ANALYTICS_SITE_COOKIE, isReportTab, type AnalyticsTab } from "./analytics-tabs";
import {
    GeographySection,
    PagesSection,
    RealtimeSection,
    RowLabel,
    SourcesSection,
    WorldMap,
    sectionTitleKey
} from "./analytics-sections";
import { List, Plus } from "lucide-react";
import { Annotations } from "./annotations";
import { writeClipboardText } from "@polaris/ui/clipboard";
import { grouped, percent, duration, notesByPoint } from "./analytics-format";

const RANGES: VisitRange[] = ["24h", "7d", "30d", "90d", "12m"];

export function AnalyticsView({
    scope,
    siteId,
    range,
    canOperate,
    seesPolaris = canOperate,
    canAdd = false,
    tab = "overview"
}: {
    scope: AnalyticsScope;
    siteId: string;
    range: VisitRange;
    canOperate: boolean;
    /** Whether Polaris's own traffic is offered: an operator, or somebody it was shared with. */
    seesPolaris?: boolean;
    /** Whether this reader may add a site of their own. */
    canAdd?: boolean;
    tab?: AnalyticsTab;
}) {
    const t = useTranslations("analytics");
    const pathname = usePathname();
    const { filters, filtersParam, set: setFilters, add: addFilter } = useFilterNav();
    const router = useRouter();
    const searchParams = useSearchParams();
    const compare = searchParams.get("compare") === "year" ? "year" : "previous";
    const setCompare = (next: "previous" | "year") => {
        const params = new URLSearchParams(searchParams.toString());
        if (next === "year") params.set("compare", "year");
        else params.delete("compare");
        router.replace(`${pathname}?${params.toString()}`);
    };
    const [data, setData] = useState<AnalyticsOverview | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const [, startLoad] = useTransition();
    // Null while it is still arriving, which is not the same as an account with
    // nothing to measure - and the difference is a dropdown that says "no services
    // yet" to somebody who has forty.
    const [services, setServices] = useState<SiteOption[] | null>(null);
    const [sharing, setSharing] = useState(false);

    // After the screen, never before it: this walks every project the account can
    // reach, and it only fills the picker in the header.
    useEffect(() => {
        let cancelled = false;
        void polls
            .analyticsSites()
            .then((result) => {
                if (!cancelled) setServices(result.sites);
            })
            .catch(() => {
                if (!cancelled) setServices([]);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    // Landing on Analytics with no service named. The first one is chosen once the
    // list is known, and written into the address so the page stays linkable.
    const choices = services?.filter((service) => (service.scope ?? "application") === scope) ?? null;
    useEffect(() => {
        if (!scopeNeedsTarget(scope) || siteId || !choices || choices.length === 0) return;
        const first = choices[0]!.id;
        router.replace(`${pathname}?scope=${scope}&id=${encodeURIComponent(first)}&range=${range}`);
    }, [scope, siteId, choices, range, router, pathname]);

    // The rail links at bare routes; remember what is open so the next section
    // opened from it lands on the same site (read back in `analytics-page`).
    useEffect(() => {
        if (scopeNeedsTarget(scope) && !siteId) return;
        document.cookie = `${ANALYTICS_SITE_COOKIE}=${encodeURIComponent(`${scope}:${siteId}`)}; path=/analytics; max-age=31536000; samesite=lax`;
    }, [scope, siteId]);

    const load = useCallback(() => {
        // Nothing to ask about yet: the address names no service and the list that
        // would choose one has not arrived. Asking anyway answers "that is not
        // something Polaris measures", which is a sentence about a URL nobody typed.
        if (scopeNeedsTarget(scope) && !siteId) return;
        startLoad(async () => {
            const result = await polls.analyticsOverview({
                scopeType: scope,
                scopeId: siteId,
                range,
                filters: filtersParam,
                compare
            });
            if ("error" in result) {
                setFailure(result.error);
                setData(null);
                return;
            }
            setFailure(null);
            setData(result);
        });
    }, [scope, siteId, range, filtersParam, compare]);

    useEffect(load, [load]);

    /** Move the screen first and let the server confirm, so a switch follows the
     *  finger. Only a real failure puts it back. */
    const mutate = useCallback(
        (
            patch: (current: AnalyticsOverview) => AnalyticsOverview,
            run: () => Promise<{ error?: string }>
        ) => {
            setData((current) => {
                if (!current) return current;
                const previous = current;
                setFailure(null);
                void run().then((result) => {
                    if (result.error) {
                        setFailure(result.error);
                        setData(previous);
                    } else {
                        load();
                    }
                });
                return patch(current);
            });
        },
        [load]
    );

    const nothingToMeasure = scopeNeedsTarget(scope) && choices !== null && choices.length === 0;

    return (
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
            <div className="flex flex-col gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="flex min-w-0 flex-[1_1_16rem] flex-wrap items-baseline gap-2">
                    <h1 className="text-[1.0625rem] font-semibold tracking-tight">
                        {t(sectionTitleKey(isReportTab(tab) ? "reports" : tab))}
                    </h1>
                    {data ? (
                        <span className="hidden min-w-0 truncate text-sm text-muted-foreground md:inline">
                            {data.site.name}
                        </span>
                    ) : null}
                    {data && data.view.online > 0 ? (
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft px-2 py-0.5 text-xs font-medium text-success-ink">
                            <span className="size-1.5 animate-pulse rounded-full bg-success" />
                            {t("view.online", { count: grouped(data.view.online) })}
                        </span>
                    ) : null}
                </div>
                {data?.shared ? <Badge variant="neutral">{t("view.sharedWithYou")}</Badge> : null}
                <div className="ms-auto flex shrink-0 items-center gap-1">
                {/* The list of every site, and adding one, belong beside the
                    picker that moves between sites - not to the site on screen.
                    Icons alone on a phone, so the title row never spills. */}
                <Button asChild size="sm" variant="ghost" className="shrink-0" title={t("sites.all")}>
                    <Link href="/analytics/sites" aria-label={t("sites.all")}>
                        <List aria-hidden="true" />
                        <span className="hidden sm:inline">{t("sites.all")}</span>
                    </Link>
                </Button>
                {canAdd ? (
                    <Button asChild size="icon" variant="ghost" className="shrink-0" title={t("sites.add")}>
                        <Link href="/analytics/sites/new" aria-label={t("sites.add")}>
                            <Plus aria-hidden="true" />
                        </Link>
                    </Button>
                ) : null}
                {data?.canShare && (siteId || !scopeNeedsTarget(scope)) ? (
                    <Button
                        variant="outline"
                        size="sm"
                        className="shrink-0"
                        title={t("view.share")}
                        aria-label={t("view.share")}
                        onClick={() => setSharing(true)}
                    >
                        <Share2 aria-hidden="true" />
                        <span className="hidden sm:inline">{t("view.share")}</span>
                    </Button>
                ) : null}
                </div>
                </div>
                <p className="text-sm text-muted-foreground">
                    {t(`sectionHints.${isReportTab(tab) ? "reports" : tab}` as NamespaceKey<"analytics">)}
                </p>
                {/* In the app bar from md up; its own full-width row below that. */}
                <SitePicker
                    scope={scope}
                    siteId={siteId}
                    services={services}
                    canOperate={seesPolaris}
                />
                {sharing && data ? (
                    <ShareDialog
                        open
                        onOpenChange={(open) => {
                            if (!open) setSharing(false);
                        }}
                        subject="analytics.site"
                        subjectId={scope === "application" ? siteId : data.site.id}
                        name={data.site.name}
                    />
                ) : null}
                <RangeTabs range={range} />
                {data ? (
                    <AskPolarButton
                        variant="ghost"
                        label={t("askPolar.label")}
                        question={t("askPolar.question")}
                        quote={() =>
                            trafficExcerpt({
                                site: data.site.name,
                                range,
                                filters,
                                overview: data.view.overview,
                                previous: data.previous,
                                breakdowns: data.view.breakdowns
                            })
                        }
                    />
                ) : null}
                <FilterBar
                    filters={filters}
                    set={setFilters}
                    data={data}
                    scope={scope}
                    siteId={siteId}
                    onSaved={load}
                />
                {isReportTab(tab) ? <SectionTabs tab={tab} /> : null}
            </div>

            {failure ? (
                <div
                    role="alert"
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-danger-edge bg-danger-soft px-4 py-3 text-sm text-danger-ink"
                >
                    <span className="min-w-0 flex-1 basis-48">{failure}</span>
                    <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={load}>
                        <RefreshCw aria-hidden="true" />
                        {t("sessions.retry")}
                    </Button>
                </div>
            ) : null}

            {/* A read that failed with nothing to show: the sentence above and its
                button, not skeletons that promise numbers which are not coming. */}
            {failure && !data ? null : nothingToMeasure ? (
                <p className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                    {scope === "external" ? t("view.noWebsites") : t("view.noServices")}
                </p>
            ) : (
                <FilterPick.Provider value={addFilter}>
                    {tab === "overview" ? (
                        <>
                            <AnalyticsSection title={t("groups.traffic")}>
                                <Overview data={data} range={range} compare={compare} onCompare={setCompare} onReload={load} />
                            </AnalyticsSection>
                            <Breakdowns data={data} />
                            <Card className="min-w-0">
                                <CardHeader className="pb-2">
                                    <CardTitle className="flex items-center gap-2 text-sm">
                                        <Globe className="size-4 text-muted-foreground" aria-hidden />
                                        {t("map.title")}
                                    </CardTitle>
                                </CardHeader>
                                <CardBody>
                                    <WorldMap
                                        rows={data?.view.breakdowns.country ?? null}
                                        unavailable={data?.view.unavailable.includes("country") ?? false}
                                    />
                                </CardBody>
                            </Card>
                            <Recent data={data} />
                        </>
                    ) : tab === "realtime" || tab === "pages" || tab === "sources" || tab === "geography" ? (
                        data ? (
                            (() => {
                                const panel = { data, scope, siteId, filtersParam, onSaved: load };
                                if (tab === "realtime") return <RealtimeSection {...panel} />;
                                if (tab === "pages") return <PagesSection {...panel} />;
                                if (tab === "sources") return <SourcesSection {...panel} />;
                                return <GeographySection {...panel} />;
                            })()
                        ) : (
                            <Skeleton className="h-48 w-full" />
                        )
                    ) : data ? (
                        <ReportPanel
                            tab={tab}
                            data={data}
                            scope={scope}
                            siteId={siteId}
                            filtersParam={filtersParam}
                            onSaved={load}
                        />
                    ) : (
                        <Skeleton className="h-48 w-full" />
                    )}
                    {tab === "site" && data && data.level !== "view" ? (
                        <TrackerPanel data={data} scope={scope} siteId={siteId} mutate={mutate} />
                    ) : null}
                    {tab === "site" && data && canOperate ? (
                        <SettingsPanel data={data} mutate={mutate} />
                    ) : null}
                </FilterPick.Provider>
            )}
        </div>
    );
}

/** Scope and site, in the app bar beside the switcher - the same place Deploy and
 *  the firewall put theirs, so the header always says what you are looking at. */
function SitePicker({
    scope,
    siteId,
    services,
    canOperate
}: {
    scope: AnalyticsScope;
    siteId: string;
    /** Null while the list is still arriving. */
    services: SiteOption[] | null;
    canOperate: boolean;
}) {
    const t = useTranslations("analytics");
    const router = useRouter();
    const pathname = usePathname();
    const params = useSearchParams();
    const scopes = ANALYTICS_SCOPES.filter((entry) => canOperate || entry.value !== "polaris");
    const ofScope = (kind: AnalyticsScope) =>
        services?.filter((service) => (service.scope ?? "application") === kind) ?? null;
    const choices = ofScope(scope);

    function go(nextScope: AnalyticsScope, nextId: string) {
        const next = new URLSearchParams(params.toString());
        next.set("scope", nextScope);
        if (nextId) next.set("id", nextId);
        else next.delete("id");
        // Filters name pages and referrers of the site they were set on.
        next.delete("f");
        router.push(`${pathname}?${next.toString()}`);
    }

    const scopeSelect = (
        <Select
            value={scope}
            aria-label={t("view.whatToMeasure")}
            className="h-8 min-w-0 flex-1 font-medium tb-md:w-36 tb-md:min-w-[9rem] tb-md:flex-none"
            options={scopes.map((entry) => ({
                value: entry.value,
                label: t(`scopes.${entry.value}`)
            }))}
            onValueChange={(value) => {
                const next = value as AnalyticsScope;
                go(next, scopeNeedsTarget(next) ? (ofScope(next)?.[0]?.id ?? "") : "");
            }}
        />
    );

    const siteSelect = !scopeNeedsTarget(scope) ? null : choices === null ? (
        // The shape of the control that is coming, rather than a gap the header
        // closes up and then reopens.
        <Skeleton className="h-8 min-w-0 flex-1 tb-md:w-60 tb-md:min-w-[15rem] tb-md:flex-none" />
    ) : choices.length > 0 ? (
        <Select
            value={siteId || (choices[0]?.id ?? "")}
            aria-label={t(`scopes.${scope}` as NamespaceKey<"analytics">)}
            className="h-8 min-w-0 flex-1 tb-md:w-60 tb-md:min-w-[15rem] tb-md:flex-none"
            options={choices.map((service) => ({ value: service.id, label: service.label }))}
            onValueChange={(value) => go(scope, value)}
        />
    ) : (
        <span className="min-w-0 truncate text-sm text-muted-foreground" title={t("view.noServicesShort")}>
            {t("view.noServicesShort")}
        </span>
    );

    const siteValue = choices?.find((service) => service.id === (siteId || choices[0]?.id))?.label ?? (choices?.length === 0 ? t("view.noServicesShort") : "");
    const headerScopes: HeaderScope[] = [{ key: "scope", label: t("view.whatToMeasure"), control: scopeSelect, value: t(`scopes.${scope}`) }];
    if (siteSelect) headerScopes.push({ key: "site", label: t(`scopes.${scope}` as NamespaceKey<"analytics">), control: siteSelect, value: siteValue });

    return <HeaderPortal scopes={headerScopes} />;
}

function RangeTabs({ range }: { range: VisitRange }) {
    const t = useTranslations("analytics");
    const params = useSearchParams();
    const pathname = usePathname();
    return (
        <ScrollRow className="no-scrollbar -mx-1 flex gap-1 px-1">
            {RANGES.map((value) => {
                const next = new URLSearchParams(params.toString());
                next.set("range", value);
                const active = value === range;
                return (
                    <Link
                        key={value}
                        href={`${pathname}?${next.toString()}`}
                        scroll={false}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                            "shrink-0 rounded-md border px-2.5 py-1 text-xs transition-colors",
                            active
                                ? "border-primary/40 bg-primary/10 font-medium text-primary"
                                : "border-border text-muted-foreground hover:text-foreground"
                        )}
                    >
                        {t(`ranges.r${value}` as NamespaceKey<"analytics">)}
                    </Link>
                );
            })}
        </ScrollRow>
    );
}

function Overview({
    data,
    range,
    compare,
    onCompare,
    onReload
}: {
    data: AnalyticsOverview | null;
    range: VisitRange;
    compare: "previous" | "year";
    onCompare: (next: "previous" | "year") => void;
    onReload: () => void;
}) {
    const t = useTranslations("analytics");
    const format = useDisplayFormat();
    const multiDay = range !== "24h";

    const previous = data?.previous ?? null;
    const cards: {
        label: string;
        value: string;
        hint: string;
        now?: number | null;
        before?: number | null;
        lowerIsBetter?: boolean;
    }[] = data
        ? [
              {
                  label: multiDay ? t("cards.dailyVisitors") : t("cards.visitors"),
                  value: grouped(data.view.overview.visitors),
                  now: data.view.overview.visitors,
                  before: previous?.visitors,
                  // Sessions rotate daily and are cookieless, so there is no identity to
                  // deduplicate across days. Saying so beats quietly showing a number
                  // that means something different at every range.
                  hint: multiDay ? t("cards.dailyVisitorsHint") : t("cards.visitorsHint")
              },
              {
                  label: t("cards.pageviews"),
                  value: grouped(data.view.overview.views),
                  now: data.view.overview.views,
                  before: previous?.views,
                  hint: t("cards.pageviewsHint")
              },
              {
                  label: t("cards.bounce"),
                  value: percent(data.view.overview.bounceRate),
                  now: data.view.overview.bounceRate,
                  before: previous?.bounceRate,
                  lowerIsBetter: true,
                  hint: t("cards.bounceHint")
              },
              {
                  label: t("cards.duration"),
                  value: duration(data.view.overview.avgVisitSec),
                  now: data.view.overview.avgVisitSec,
                  before: previous?.avgVisitSec,
                  hint: data.site.trackerEnabled ? t("cards.durationHint") : t("cards.durationOff")
              }
          ]
        : [];

    return (
        <div className="flex flex-col gap-4">
            <div className="flex min-w-0 items-center justify-end gap-2">
                <span className="truncate text-xs text-muted-foreground">{t("compare.label")}</span>
                <Select
                    value={compare}
                    aria-label={t("compare.label")}
                    className="h-8 w-44 min-w-0"
                    options={[
                        { value: "previous", label: t("compare.previous") },
                        { value: "year", label: t("compare.year") }
                    ]}
                    onValueChange={(value) => onCompare(value === "year" ? "year" : "previous")}
                />
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {data
                    ? cards.map((card) => (
                          <Card key={card.label}>
                              <CardBody className="flex flex-col gap-1 p-4">
                                  <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                                      {card.label}
                                  </span>
                                  <span className="flex items-baseline gap-2">
                                      <span className="text-2xl font-semibold tabular-nums">
                                          {card.value}
                                      </span>
                                      <Delta
                                          current={card.now ?? null}
                                          previous={card.before}
                                          lowerIsBetter={card.lowerIsBetter}
                                          year={compare === "year"}
                                      />
                                  </span>
                                  <span className="text-xs text-muted-foreground">{card.hint}</span>
                              </CardBody>
                          </Card>
                      ))
                    : Array.from({ length: 4 }, (_, index) => (
                          <Card key={index}>
                              <CardBody className="flex flex-col gap-2 p-4">
                                  <Skeleton className="h-3 w-20" />
                                  <Skeleton className="h-7 w-16" />
                                  <Skeleton className="h-3 w-full" />
                              </CardBody>
                          </Card>
                      ))}
            </div>

            <Card>
                <CardHeader className="flex-row items-center justify-between gap-2">
                    <CardTitle className="flex items-center gap-2">
                        <TrendingUp className="size-4 text-muted-foreground" /> {t("view.traffic")}
                    </CardTitle>
                    {data?.view.source === "daily" ? (
                        <span className="text-xs text-muted-foreground">{t("view.fromDaily")}</span>
                    ) : null}
                </CardHeader>
                <CardBody>
                    {data ? (
                        <TimeSeriesChart
                            points={(() => {
                                const notes = notesByPoint(data.view.series, [
                                    ...data.annotations,
                                    ...data.deploys.map((deploy) => ({
                                        at: deploy.at,
                                        text: deploy.version
                                            ? t("annotations.deployed", { version: deploy.version })
                                            : t("annotations.deployedImage")
                                    }))
                                ]);
                                return data.view.series.map((point, index) => ({
                                    t: point.t,
                                    v: point.views,
                                    ...(notes.has(index) ? { note: notes.get(index) } : {})
                                }));
                            })()}
                            markers={[...data.annotations, ...data.deploys].map((mark) => mark.at)}
                            from={data.view.from}
                            to={data.view.to}
                            summary="sum"
                            label={t("cards.pageviews")}
                            format={grouped}
                            formatTime={(at) => format.dateTime(at)}
                        />
                    ) : (
                        <Skeleton className="h-[132px] w-full" />
                    )}
                    {data ? (
                        <Annotations
                            site={data.site}
                            notes={data.annotations}
                            canEdit={data.level !== "view"}
                            onChange={onReload}
                        />
                    ) : null}
                </CardBody>
            </Card>
        </div>
    );
}

/**
 * The breakdowns, grouped rather than stacked.
 *
 * Fourteen lists one under another is a page nobody scrolls to the bottom of, and
 * most of them are empty on any given site. Related ones share a card and a set of
 * tabs, which is how both Umami and Vercel lay this out - the tab labels double as
 * the answer to "can I see that here", so nothing is hidden by being grouped.
 */
interface Panel {
    label: string;
    rows: readonly VisitRow[] | null;
    /** The breakdown this list answers, so a row can narrow the screen to it. */
    dimension?: VisitDimension;
    empty: string;
    render?: (key: string) => React.ReactNode;
}

/** One card: a row of tabs and the list under whichever is chosen. The bar behind a
 *  row is its share of the top row, the only comparison that survives a list where
 *  the first entry is ten times the second. */
function BreakdownCard({ icon: Icon, panels }: { icon?: typeof Globe; panels: Panel[] }) {
    const [active, setActive] = useState(0);
    const pick = useFilterPick();
    const t = useTranslations("analytics");
    const panel = panels[Math.min(active, panels.length - 1)];
    const narrow = panel?.dimension ? BREAKDOWN_FILTER[panel.dimension] : undefined;
    if (!panel) return null;
    const rows = panel.rows;
    const top = rows && rows.length > 0 ? Math.max(...rows.map((row) => row.visitors)) : 0;

    return (
        <Card>
            <CardHeader className="pb-2">
                <ScrollRow className="no-scrollbar -mx-1 flex items-center gap-1 px-1">
                    {Icon ? <Icon className="me-1 size-4 shrink-0 text-muted-foreground" /> : null}
                    {panels.map((entry, index) => (
                        <button
                            key={entry.label}
                            type="button"
                            onClick={() => setActive(index)}
                            aria-pressed={index === active}
                            className={cn(
                                "shrink-0 rounded-md px-2 py-1 text-sm transition-colors",
                                index === active
                                    ? "bg-muted font-medium text-foreground"
                                    : "text-muted-foreground hover:text-foreground"
                            )}
                        >
                            {entry.label}
                        </button>
                    ))}
                </ScrollRow>
            </CardHeader>
            <CardBody>
                {rows === null ? (
                    <div className="flex flex-col gap-2 py-1">
                        {Array.from({ length: 5 }, (_, index) => (
                            <Skeleton key={index} className="h-5 w-full" />
                        ))}
                    </div>
                ) : rows.length === 0 ? (
                    <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                        {panel.empty}
                    </p>
                ) : (
                    <ul className="flex flex-col">
                        {rows.map((row) => (
                            <li
                                key={row.key}
                                className="relative flex items-center gap-3 py-1.5 text-sm"
                            >
                                <span
                                    aria-hidden
                                    className="absolute inset-y-0.5 start-0 rounded bg-primary/10"
                                    style={{
                                        width: `${top > 0 ? Math.max(2, (row.visitors / top) * 100) : 0}%`
                                    }}
                                />
                                {pick && narrow ? (
                                    <button
                                        type="button"
                                        className="relative min-w-0 flex-1 truncate ps-2 text-start hover:underline"
                                        title={t("filters.narrowTo", { value: row.key })}
                                        onClick={() => pick(narrow, row.key)}
                                    >
                                        {panel.render ? panel.render(row.key) : row.key}
                                    </button>
                                ) : (
                                    <span
                                        className="relative min-w-0 flex-1 truncate ps-2"
                                        title={row.key}
                                    >
                                        {panel.render ? panel.render(row.key) : row.key}
                                    </span>
                                )}
                                <span className="relative shrink-0 pe-2 tabular-nums">
                                    {grouped(row.visitors)}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </CardBody>
        </Card>
    );
}

function Breakdowns({ data }: { data: AnalyticsOverview | null }) {
    const t = useTranslations("analytics");
    const rows = data?.view.breakdowns ?? null;
    // Over a long range these come from the daily totals, which do not carry the
    // per-visit dimensions. Saying so beats an empty panel that reads as "nobody used
    // a screen size this quarter".
    const unavailable = new Set(data?.view.unavailable ?? []);
    const why = (dimension: VisitDimension, otherwise: string) =>
        unavailable.has(dimension) ? t("breakdowns.notKept") : otherwise;

    return (
        <>
            <AnalyticsSection title={t("groups.content")}>
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <BreakdownCard
                panels={[
                    {
                        label: t("breakdowns.pages"),
                        rows: rows?.path ?? null,
                        dimension: "path",
                        empty: t("breakdowns.noPages")
                    },
                    {
                        label: t("breakdowns.entry"),
                        rows: rows?.entry ?? null,
                        dimension: "entry",
                        empty: why("entry", t("breakdowns.noVisits"))
                    },
                    {
                        label: t("breakdowns.exit"),
                        rows: rows?.exit ?? null,
                        dimension: "exit",
                        empty: why("exit", t("breakdowns.noVisits"))
                    }
                ]}
            />
            <BreakdownCard
                panels={[
                    {
                        label: t("breakdowns.referrers"),
                        rows: rows?.referrer ?? null,
                        dimension: "referrer",
                        empty: t("breakdowns.nowhere")
                    },
                    {
                        label: t("breakdowns.channels"),
                        rows: rows?.channel ?? null,
                        dimension: "channel",
                        empty: t("breakdowns.nothing")
                    },
                    {
                        label: t("breakdowns.campaigns"),
                        rows: rows?.campaign ?? null,
                        dimension: "campaign",
                        empty: why("campaign", t("breakdowns.noCampaigns"))
                    }
                ]}
            />
                </div>
            </AnalyticsSection>
            <AnalyticsSection title={t("groups.audience")}>
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <BreakdownCard
                icon={MonitorSmartphone}
                panels={[
                    {
                        label: t("breakdowns.browsers"),
                        rows: rows?.browser ?? null,
                        dimension: "browser",
                        render: (value) => <RowLabel dimension="browser" value={value} />,
                        empty: t("breakdowns.nothing")
                    },
                    {
                        label: t("breakdowns.systems"),
                        rows: rows?.os ?? null,
                        dimension: "os",
                        render: (value) => <RowLabel dimension="os" value={value} />,
                        empty: t("breakdowns.nothing")
                    },
                    {
                        label: t("breakdowns.devices"),
                        rows: rows?.device ?? null,
                        dimension: "device",
                        render: (value) => <RowLabel dimension="device" value={value} />,
                        empty: t("breakdowns.nothing")
                    },
                    {
                        label: t("breakdowns.screens"),
                        rows: rows?.screen ?? null,
                        dimension: "screen",
                        render: (value) => <RowLabel dimension="screen" value={value} />,
                        empty: why("screen", t("breakdowns.noScreens"))
                    }
                ]}
            />
            <BreakdownCard
                icon={Globe}
                panels={[
                    {
                        label: t("breakdowns.countries"),
                        rows: rows?.country ?? null,
                        dimension: "country",
                        empty: t("breakdowns.noCountries"),
                        render: (code) => <RowLabel dimension="country" value={code} />
                    },
                    {
                        label: t("breakdowns.languages"),
                        rows: rows?.language ?? null,
                        dimension: "language",
                        empty: why("language", t("breakdowns.nothing"))
                    }
                ]}
            />
            <BreakdownCard
                panels={[
                    {
                        label: t("breakdowns.addresses"),
                        rows: rows?.ip ?? null,
                        dimension: "ip",
                        empty: why("ip", t("breakdowns.nothing")),
                        render: (ip) => <IpRow ip={ip} />
                    }
                ]}
            />
                </div>
            </AnalyticsSection>
            <AnalyticsSection title={t("groups.activity")}>
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <BreakdownCard
                panels={[
                    {
                        label: t("breakdowns.events"),
                        rows: rows?.event ?? null,
                        dimension: "event",
                        empty: t("breakdowns.noEvents")
                    }
                ]}
            />
                </div>
            </AnalyticsSection>
        </>
    );
}

/** An address is the start of a question, not the end of one - so it links at the
 *  place that can answer it. */
function IpRow({ ip }: { ip: string }) {
    const t = useTranslations("analytics");
    return (
        <span className="inline-flex min-w-0 items-center gap-1.5">
            <span className="truncate font-mono text-xs">{ip}</span>
            <Link
                href="/firewall"
                title={t("breakdowns.firewall", { ip })}
                className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
            >
                <ShieldCheck className="size-3.5" />
            </Link>
        </span>
    );
}

function Recent({ data }: { data: AnalyticsOverview | null }) {
    const t = useTranslations("analytics");
    const format = useDisplayFormat();
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm">
                    <Activity className="size-4 text-muted-foreground" /> {t("recent.title")}
                </CardTitle>
            </CardHeader>
            <CardBody>
                {!data ? (
                    <div className="flex flex-col gap-2">
                        {Array.from({ length: 6 }, (_, index) => (
                            <Skeleton key={index} className="h-6 w-full" />
                        ))}
                    </div>
                ) : data.recent.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">
                        {t("recent.none")}
                    </p>
                ) : (
                    <>
                    {/* A phone reads each visit as a card: seven columns side by
                        side only fit from sm up. */}
                    <ul className="-mx-1 flex flex-col divide-y divide-border/40 sm:hidden">
                        {data.recent.map((visit) => (
                            <li key={visit.id} className="flex min-w-0 flex-col gap-1 px-1 py-2.5 text-sm">
                                <span className="flex min-w-0 items-baseline gap-2">
                                    <span
                                        className="min-w-0 flex-1 truncate font-mono text-xs"
                                        title={visit.lastPath ?? undefined}
                                    >
                                        {visit.lastPath ?? "-"}
                                    </span>
                                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                        {format.time(visit.lastSeenAt, { seconds: true })}
                                    </span>
                                </span>
                                <span className="flex min-w-0 items-baseline gap-2 text-xs text-muted-foreground">
                                    <span className="min-w-0 flex-1 truncate">
                                        {visit.country ? <CountryFlag code={visit.country} className="me-1.5 align-middle" /> : null}
                                        {visit.referrerSource ?? t("recent.direct")}
                                        {" - "}
                                        <span className="me-1.5 inline-block align-middle">
                                            <ClientMark type="browser" value={visit.browser} />
                                        </span>
                                        {t("recent.clientOn", { browser: visit.browser, os: visit.os })}
                                    </span>
                                    <span className="shrink-0 tabular-nums">
                                        {t("recent.pagesShort", { count: visit.views })}
                                        {visit.durationSec > 0 ? ` - ${duration(visit.durationSec)}` : ""}
                                    </span>
                                </span>
                                {visit.ip ? (
                                    <span className="truncate font-mono text-[11px] text-foreground-subtle" title={visit.ip}>
                                        {visit.ip}
                                    </span>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                    <div className="-mx-2 hidden overflow-x-auto sm:block">
                        <table className="w-full min-w-[40rem] text-sm">
                            <thead className="text-start text-xs text-muted-foreground">
                                <tr className="border-b border-border/60">
                                    <th className="px-2 py-1.5 font-medium">
                                        {t("recent.lastSeen")}
                                    </th>
                                    <th className="px-2 py-1.5 font-medium">
                                        {t("recent.address")}
                                    </th>
                                    <th className="px-2 py-1.5 font-medium">
                                        {t("recent.whereFrom")}
                                    </th>
                                    <th className="whitespace-nowrap px-2 py-1.5 font-medium">
                                        {t("recent.lastPage")}
                                    </th>
                                    <th className="px-2 py-1.5 font-medium">
                                        {t("recent.client")}
                                    </th>
                                    <th className="px-2 py-1.5 text-end font-medium">
                                        {t("breakdowns.pages")}
                                    </th>
                                    <th className="px-2 py-1.5 text-end font-medium">
                                        {t("recent.time")}
                                    </th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border/40">
                                {data.recent.map((visit) => (
                                    <tr key={visit.id} className="hover:bg-muted/40">
                                        <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">
                                            {format.time(visit.lastSeenAt, { seconds: true })}
                                        </td>
                                        <td className="whitespace-nowrap px-2 py-1.5 font-mono text-xs">
                                            {visit.ip ?? "-"}
                                        </td>
                                        <td className="whitespace-nowrap px-2 py-1.5">
                                            {visit.country ? <CountryFlag code={visit.country} className="me-1.5 align-middle" /> : null}
                                            {visit.referrerSource ?? t("recent.direct")}
                                        </td>
                                        <td
                                            className="max-w-[16rem] truncate px-2 py-1.5 font-mono text-xs"
                                            title={visit.lastPath ?? undefined}
                                        >
                                            {visit.lastPath ?? "-"}
                                        </td>
                                        <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">
                                            {t("recent.clientOn", {
                                                browser: visit.browser,
                                                os: visit.os
                                            })}
                                        </td>
                                        <td className="px-2 py-1.5 text-end tabular-nums">
                                            {grouped(visit.views)}
                                        </td>
                                        <td className="px-2 py-1.5 text-end tabular-nums text-muted-foreground">
                                            {visit.durationSec > 0
                                                ? duration(visit.durationSec)
                                                : "-"}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    </>
                )}
            </CardBody>
        </Card>
    );
}

type Mutate = (
    patch: (current: AnalyticsOverview) => AnalyticsOverview,
    run: () => Promise<{ error?: string }>
) => void;

function TrackerPanel({
    data,
    scope,
    siteId,
    mutate
}: {
    data: AnalyticsOverview;
    scope: AnalyticsScope;
    siteId: string;
    mutate: Mutate;
}) {
    const t = useTranslations("analytics");
    const [copied, setCopied] = useState(false);
    const [rotating, startRotate] = useTransition();
    // The snippet is pasted into somebody else's site, so it has to name the address
    // Polaris answers on publicly - a LAN hostname would load nothing out there.
    const baseUrl = useAppUrl();
    // Deferred and de-prioritised in the snippet itself, so the measurement never
    // competes with the page it is measuring - a browser that does not know
    // `fetchpriority` ignores it.
    const snippet = `<script defer fetchpriority="low" src="${baseUrl}/analytics.js" data-key="${data.site.publicKey}"></script>`;

    return (
        <Card>
            <CardHeader>
                <CardTitle className="text-sm">{t("tracker.title")}</CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">
                    {t(scope === "external" ? "tracker.introExternal" : "tracker.intro")}
                </p>
                <AnalyticsGuideLink />

                <label className="flex items-start gap-3">
                    <Switch
                        checked={data.site.trackerEnabled}
                        onChange={(checked) =>
                            mutate(
                                (current) => ({
                                    ...current,
                                    site: { ...current.site, trackerEnabled: checked }
                                }),
                                () =>
                                    setTrackerEnabledAction({
                                        scopeType: scope,
                                        scopeId: siteId,
                                        enabled: checked
                                    })
                            )
                        }
                        aria-label={t("tracker.accept")}
                    />
                    <span className="flex flex-col gap-0.5">
                        <span className="text-sm font-medium">{t("tracker.accept")}</span>
                        <span className="text-xs text-muted-foreground">
                            {t("tracker.acceptHint")}
                        </span>
                    </span>
                </label>

                {data.site.trackerEnabled && scope === "polaris" ? (
                    <p className="text-xs text-muted-foreground">{t("tracker.builtIn")}</p>
                ) : data.site.trackerEnabled ? (
                    <div className="flex flex-col gap-2">
                        <span className="text-xs font-medium text-muted-foreground">
                            {t("tracker.paste")}
                        </span>
                        <div className="flex flex-wrap items-start gap-2">
                            <CodeView
                                value={snippet}
                                language="html"
                                label={t("tracker.paste")}
                                copyable={false}
                                className="min-w-0 flex-1 basis-64"
                            />
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="shrink-0"
                                onClick={() => {
                                    void writeClipboardText(snippet).then(() => {
                                        setCopied(true);
                                        setTimeout(() => setCopied(false), 1500);
                                    });
                                }}
                            >
                                {copied ? (
                                    <Check className="size-4" />
                                ) : (
                                    <Copy className="size-4" />
                                )}
                                {copied ? t("tracker.copied") : t("tracker.copy")}
                            </Button>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <span>{t("tracker.noCookies")}</span>
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={rotating}
                                onClick={() =>
                                    startRotate(async () => {
                                        await rotateTrackerKeyAction({
                                            scopeType: scope,
                                            scopeId: siteId
                                        });
                                    })
                                }
                            >
                                <RefreshCw className={cn("size-3.5", rotating && "animate-spin")} />{" "}
                                {t("tracker.newKey")}
                            </Button>
                        </div>
                    </div>
                ) : null}
            </CardBody>
        </Card>
    );
}

function SettingsPanel({ data, mutate }: { data: AnalyticsOverview; mutate: Mutate }) {
    const t = useTranslations("analytics");
    const settings = data.settings;
    const [retention, setRetention] = useState(String(settings.retentionDays));

    function save(next: typeof settings) {
        mutate(
            (current) => ({ ...current, settings: next }),
            () => setAnalyticsSettingsAction(next)
        );
    }

    return (
        <Card>
            <CardHeader className="flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm">{t("settings.title")}</CardTitle>
                <Badge variant="neutral">{t("settings.wholeInstance")}</Badge>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                <label className="flex items-start gap-3">
                    <Switch
                        checked={settings.ingestEdgeLog}
                        onChange={(checked) => save({ ...settings, ingestEdgeLog: checked })}
                        aria-label={t("settings.edgeLog")}
                    />
                    <span className="flex flex-col gap-0.5">
                        <span className="text-sm font-medium">{t("settings.edgeLog")}</span>
                        <span className="text-xs text-muted-foreground">
                            {t("settings.edgeLogHint")}
                        </span>
                    </span>
                </label>

                <label className="flex items-start gap-3">
                    <Switch
                        checked={settings.countBots}
                        onChange={(checked) => save({ ...settings, countBots: checked })}
                        aria-label={t("settings.bots")}
                    />
                    <span className="flex flex-col gap-0.5">
                        <span className="text-sm font-medium">{t("settings.bots")}</span>
                        <span className="text-xs text-muted-foreground">
                            {t("settings.botsHint")}
                        </span>
                    </span>
                </label>

                <label className="flex flex-col gap-1.5">
                    <span className="text-sm font-medium">{t("settings.keepFor")}</span>
                    <span className="flex items-center gap-2">
                        <Input
                            type="number"
                            min={1}
                            max={3650}
                            value={retention}
                            onChange={(event) => setRetention(event.target.value)}
                            onBlur={() => {
                                const days = Number(retention);
                                if (!Number.isFinite(days) || days < 1 || days > 3650) {
                                    setRetention(String(settings.retentionDays));
                                    return;
                                }
                                if (days !== settings.retentionDays)
                                    save({ ...settings, retentionDays: Math.round(days) });
                            }}
                            className="w-28"
                        />
                        <span className="text-sm text-muted-foreground">{t("settings.days")}</span>
                    </span>
                    <span className="text-xs text-muted-foreground">{t("settings.keepHint")}</span>
                </label>
            </CardBody>
        </Card>
    );
}
