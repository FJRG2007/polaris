"use client";

/**
 * The owner's sales reports, made for a phone: today live, or any range of
 * days, by hour, day, product, category, waiter, table, area and payment
 * method, with comps, discounts, voids and refunds, covers and the average
 * check, each against the period before, and the lot to Excel or CSV. Under
 * it, the full invoices issued in the period, with their own export.
 *
 * The frame (the period chips, the headings) is on screen at once; the last
 * report seen for the same period is drawn from the cache straight away and
 * swapped when the fresh one lands, so only a period never seen before waits,
 * and only its figures show a skeleton. While the period is still running the
 * report follows the till: every payment refreshes it.
 *
 * A manager with more than one venue picks one, or "All venues": every venue
 * on its own business day, added up per currency (never across two), with a
 * line per venue beside the totals and a venue column in the export.
 */

import { CHANNELS, type Channel } from "../model/availability";
import { TOUCH } from "./touch";
import { LoadFailed, NoVenue } from "./states";
import { InvoiceBookPanel } from "./invoice-book";
import { useHospitalityFormat } from "./format";
import { methodKey } from "../model/till-schemas";
import { useHospitalityLive } from "./live-client";
import { Download, RefreshCw } from "lucide-react";
import { readReportAction } from "../actions/reports";
import { changeBp, type SalesReport } from "../model/report-shape";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue, rememberVenue, venueHref } from "./venue-choice";
import { usePathname, useRouter } from "next/navigation";
import { allVenuesSheets, reportSheets, sheetsToCsv, sheetsToXlsx } from "../model/report-xlsx";
import type { AllVenuesReport } from "../model/report-venues";
import type { VenueChoice } from "../lib/reports";
import { REPORT_PRESETS, businessDay, localDay, validDay, type ReportPreset } from "../model/report-ranges";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, EmptyState, Input, Select, Skeleton, cn, settingType, useToast } from "@polaris/ui";

interface Query {
    readonly preset: ReportPreset;
    readonly from?: string;
    readonly to?: string;
}

/** What the screen was answered: one venue's report, or every venue's, and the venues to pick from. */
interface Answer {
    readonly report: SalesReport | null;
    readonly all: AllVenuesReport | null;
    readonly venues: readonly VenueChoice[];
}

/** The picker's value for every venue at once. */
export const ALL = "all";

/** Rows a list shows before "Show all". */
const FIRST_ROWS = 8;
/** How often a running period is read again when nothing on the till moved. */
const POLL_MS = 60_000;

const cacheKey = (scope: string, query: Query) => `reports:v2:${scope}:${query.preset}:${query.from ?? ""}:${query.to ?? ""}`;

function readerZone(): string | undefined {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
        return undefined;
    }
}

function download(name: string, content: string | Uint8Array) {
    const type = typeof content === "string" ? "text/csv;charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const url = URL.createObjectURL(new Blob([content as BlobPart], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A row's name with its venue, in a report across venues. */
const withVenue = (name: string, venue: string | undefined) => (venue ? `${name} - ${venue}` : name);

export function ReportsScreen({ manager }: { manager: boolean }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const router = useRouter();
    const pathname = usePathname();
    const [query, setQuery] = useState<Query>(() => readCache<Query>("reports:query") ?? { preset: "today" });
    // "all", or the venue the device works on (the one picked on the menu).
    const [scope, setScope] = useState<string>(() => (readCache<boolean>("reports:all") ? ALL : (chosenVenue() ?? "")));
    const [draft, setDraft] = useState({ from: query.from ?? "", to: query.to ?? "" });
    const key = cacheKey(scope, query);
    // undefined: never seen this period; an answer with no report and nothing across venues: no venue yet.
    const [answer, setAnswer] = useState<Answer | undefined>(() => readCache<Answer>(key) ?? undefined);
    const [currency, setCurrency] = useState<string | null>(null);
    // Kept across periods and picks, so the picker never blinks while a new answer loads.
    const [venues, setVenues] = useState<readonly VenueChoice[]>(() => readCache<VenueChoice[]>("reports:venues") ?? []);
    const [failed, setFailed] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [updatedAt, setUpdatedAt] = useState<number | null>(null);
    // Only the answer to the latest question is drawn: a slow earlier one is dropped.
    const asked = useRef(0);

    const load = useCallback(() => {
        const ticket = ++asked.current;
        setBusy(true);
        const all = scope === ALL;
        unwrap(() => readReportAction({ venueId: all || !scope ? null : scope, all, ...query, zone: readerZone() }), t("errors.loadFailed"))
            .then((next) => {
                if (ticket !== asked.current) return;
                setFailed(null);
                setAnswer(next);
                setVenues(next.venues);
                setUpdatedAt(Date.now());
                writeCache(key, next);
                writeCache("reports:venues", next.venues);
            })
            .catch((caught: Error) => ticket === asked.current && setFailed(caught.message))
            .finally(() => ticket === asked.current && setBusy(false));
    }, [key, query, scope, t]);

    useEffect(() => {
        setAnswer(readCache<Answer>(key) ?? undefined);
        writeCache("reports:query", query);
        load();
    }, [key, load, query]);

    const all = answer?.all ?? null;
    const group = all ? (all.currencies.find((g) => g.currency === currency) ?? all.currencies[0] ?? null) : null;
    // What the tiles and lists draw: the one venue, or the venues of one currency added up.
    const report = answer === undefined ? undefined : group ? group.report : answer.report;
    const partial = report?.range.partial ?? query.preset === "today";
    useHospitalityLive(all ? null : (report?.venue.id ?? null), () => partial && load(), ["cash"]);
    useEffect(() => {
        if (!partial) return;
        const timer = setInterval(() => document.visibilityState === "visible" && load(), POLL_MS);
        return () => clearInterval(timer);
    }, [load, partial]);

    const money = useCallback((cents: number) => format.money(cents, report?.venue.currency ?? "EUR"), [format, report?.venue.currency]);
    const channelName = (key: string | null) => (CHANNELS.includes(key as Channel) ? t(`reports.channels.${key as Channel}`) : key ?? "");
    const badRange = query.preset === "custom" && Boolean(draft.from && draft.to && draft.from > draft.to);

    const pickVenue = (value: string) => {
        setScope(value);
        writeCache("reports:all", value === ALL);
        // A venue picked here is the venue every screen works on, as in the rail's switcher.
        if (value !== ALL && value !== chosenVenue()) {
            rememberVenue(value);
            router.push(venueHref(pathname, window.location.search, value));
        }
    };

    const pick = (preset: ReportPreset) => {
        if (preset !== "custom") return setQuery({ preset });
        // Today on the venue's business day once a report says what that is.
        const today = report && report.range.zone ? businessDay(Date.now(), report.range.zone, report.range.dayEndsAt) : localDay(Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone);
        const from = validDay(draft.from) ? draft.from : today;
        const to = validDay(draft.to) ? draft.to : from;
        setDraft({ from, to });
        setQuery({ preset, from, to: to < from ? from : to });
    };
    const typeDay = (field: "from" | "to", value: string) => {
        const next = { ...draft, [field]: value };
        setDraft(next);
        if (validDay(next.from) && validDay(next.to) && next.from <= next.to) setQuery({ preset: "custom", from: next.from, to: next.to });
    };

    const exportAs = async (kind: "csv" | "xlsx") => {
        if (!report) return;
        try {
            const sheets = all ? allVenuesSheets(all, t) : reportSheets(report, t);
            const name = t(all ? "reports.exportAllFile" : "reports.exportFile", { from: report.range.from, to: report.range.to });
            if (kind === "csv") download(`${name}.csv`, sheetsToCsv(sheets));
            else download(`${name}.xlsx`, await sheetsToXlsx(sheets));
        } catch (caught) {
            toast.show({ title: t("errors.generic"), body: caught instanceof Error ? caught.message : undefined });
        }
    };

    if (answer && !answer.report && !answer.all) return <NoVenue manager={manager} />;
    const waiting = report === undefined;
    const s = report?.totals;
    const change = report ? changeBp(report.totals.sales, report.previous.sales) : null;
    const subtitle = all
        ? t("reports.allVenuesNote", { count: all.venues.length })
        : report ? `${report.venue.name} - ${t("reports.zone", { zone: report.range.zone })}` : " ";

    return (
        <div className="mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-4 p-4 sm:p-6">
            <header className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                    <h2 className="truncate text-lg font-semibold">{t("reports.title")}</h2>
                    <p className={cn(settingType.small, "truncate text-muted-foreground")} title={subtitle}>{subtitle}</p>
                </div>
                {venues.length > 1 ? (
                    <div className="w-full min-w-0 sm:w-56">
                        <Select
                            aria-label={t("venue.pick")}
                            value={all || scope === ALL ? ALL : (answer?.report?.venue.id ?? scope)}
                            onValueChange={pickVenue}
                            options={[{ value: ALL, label: t("reports.allVenues") }, ...venues.map((v) => ({ value: v.id, label: v.name }))]}
                        />
                    </div>
                ) : null}
                <Button className={TOUCH} variant="outline" onClick={load} disabled={busy} aria-label={t("reports.refresh")}>
                    <RefreshCw aria-hidden className={cn(busy && "animate-spin")} />
                    <span className="hidden sm:inline">{t("reports.refresh")}</span>
                </Button>
                <Button className={TOUCH} data-primary-action disabled={!report} onClick={() => void exportAs("xlsx")} aria-label={t("reports.exportAs", { format: t("reports.excel") })}>
                    <Download aria-hidden /> {t("reports.excel")}
                </Button>
                <Button className={TOUCH} variant="outline" disabled={!report} onClick={() => void exportAs("csv")} aria-label={t("reports.exportAs", { format: t("reports.csv") })}>
                    <Download aria-hidden /> {t("reports.csv")}
                </Button>
            </header>

            <div className="flex min-w-0 max-w-full gap-1 self-start overflow-x-auto overscroll-x-contain rounded-lg bg-muted/60 p-1" role="group" aria-label={t("reports.period")}>
                {REPORT_PRESETS.map((preset) => (
                    <Button
                        key={preset}
                        className={cn(TOUCH, "shrink-0", query.preset === preset && "bg-background text-foreground shadow-sm hover:bg-background")}
                        variant="ghost"
                        aria-pressed={query.preset === preset}
                        onClick={() => pick(preset)}
                    >
                        {t(`reports.presets.${preset}`)}
                    </Button>
                ))}
            </div>
            {query.preset === "custom" ? (
                <div className="flex min-w-0 flex-col gap-2">
                    <div className="grid min-w-0 grid-cols-2 gap-3 sm:max-w-md">
                        <label className="flex min-w-0 flex-col gap-1 text-sm">
                            {t("reports.from")}
                            <Input type="date" value={draft.from} max={draft.to || undefined} onChange={(e) => typeDay("from", e.target.value)} aria-invalid={badRange || undefined} />
                        </label>
                        <label className="flex min-w-0 flex-col gap-1 text-sm">
                            {t("reports.to")}
                            <Input type="date" value={draft.to} min={draft.from || undefined} onChange={(e) => typeDay("to", e.target.value)} aria-invalid={badRange || undefined} />
                        </label>
                    </div>
                    {badRange ? <p role="alert" className="text-sm text-destructive">{t("reports.badRange")}</p> : null}
                </div>
            ) : null}

            {all && all.mixed ? (
                <div className="flex min-w-0 flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center">
                    <p className="min-w-0 flex-1 text-sm text-muted-foreground">{t("reports.mixedCurrencies", { count: all.currencies.length })}</p>
                    <div className="w-full min-w-0 sm:w-40">
                        <Select
                            aria-label={t("reports.currency")}
                            value={group?.currency ?? ""}
                            onValueChange={setCurrency}
                            options={all.currencies.map((g) => ({ value: g.currency, label: t("reports.currencyVenues", { currency: g.currency, count: g.venueIds.length }) }))}
                        />
                    </div>
                </div>
            ) : null}
            {all && all.left > 0 ? <p className={cn(settingType.small, "text-muted-foreground")}>{t("reports.venuesLeft", { count: all.left })}</p> : null}

            {failed && waiting ? <LoadFailed message={failed} onRetry={load} /> : (
                <>
                    <section className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4" aria-label={t("reports.kpi.sales")}>
                        <Tile label={t("reports.kpi.sales")} value={s && money(s.sales)} strong
                            note={report ? (
                                <>
                                    {partial ? <span className="me-1 font-medium text-emerald-700 dark:text-emerald-400">{t("reports.live")}</span> : null}
                                    {change === null ? t("reports.before", { amount: money(report.previous.sales) })
                                        : `${change > 0 ? "+" : ""}${format.rate(change)} ${t(report.range.compare === "week" ? "reports.vsWeek" : "reports.vsPeriod")}`}
                                </>
                            ) : undefined}
                        />
                        <Tile label={t("reports.kpi.net")} value={s && money(s.net)} />
                        <Tile label={t("reports.kpi.checks")} value={s && format.number(s.orders)} note={report ? t("reports.before", { amount: format.number(report.previous.orders) }) : undefined} />
                        <Tile label={t("reports.kpi.covers")} value={s && format.number(s.covers)} note={report ? t("reports.before", { amount: format.number(report.previous.covers) }) : undefined} />
                        <Tile label={t("reports.kpi.averageCheck")} value={s && money(s.averageCheck)} note={report ? t("reports.before", { amount: money(report.previous.averageCheck) }) : undefined} />
                        <Tile label={t("reports.kpi.perCover")} value={s && money(s.perCover)} />
                        <Tile label={t("reports.kpi.tips")} value={s && money(s.tips)} />
                        <Tile label={t("reports.totals.gross")} value={s && money(s.gross)} />
                    </section>

                    {all ? (
                        <Table title={t("reports.sections.venues")} waiting={false}
                            head={[t("reports.cols.venue"), t("reports.kpi.checks"), t("reports.kpi.sales"), t("reports.kpi.tips")]}
                            rows={all.venues.map((v) => [v.name, format.number(v.orders), format.money(v.sales, v.currency), format.money(v.tips, v.currency)])} />
                    ) : null}

                    <Panel title={t("reports.title")}>
                        {s ? (
                            <dl className="grid min-w-0 grid-cols-1 gap-x-6 sm:grid-cols-2">
                                <Line label={t("reports.totals.discounts")} value={money(s.discounts)} />
                                <Line label={t("reports.totals.comps")} value={money(s.comps)} />
                                {s.promotions ? <Line label={t("reports.totals.promotions")} value={money(s.promotions)} /> : null}
                                {s.surcharges ? <Line label={t("reports.totals.surcharges")} value={money(s.surcharges)} /> : null}
                                {s.service ? <Line label={t("reports.totals.service")} value={money(s.service)} /> : null}
                                <Line label={t("reports.totals.voids")} value={`${format.number(s.voids.count)} - ${money(s.voids.amount)}`} />
                                <Line label={t("reports.totals.refunds")} value={money(s.refunds)} />
                                <Line label={t("reports.totals.reopened")} value={money(s.reopened)} />
                                <Line label={t("reports.totals.walkouts")} value={`${format.number(s.walkouts.count)} - ${money(s.walkouts.lost)}`} />
                                <Line label={t("reports.totals.remakes")} value={format.number(s.remakes.quantity)} />
                                {s.tips ? <Line label={t("reports.tips.cash")} value={money(s.tipsCash ?? 0)} /> : null}
                                {s.tips ? <Line label={t("reports.tips.card")} value={money(s.tipsCard ?? 0)} /> : null}
                            </dl>
                        ) : <Skeleton className="h-28" />}
                    </Panel>

                    {report && report.totals.orders === 0 && report.refunds.length === 0 && report.voids.length === 0 ? (
                        <EmptyState title={t("reports.empty")} description={t("reports.emptyHint")} />
                    ) : (
                        <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
                            <Panel title={t("reports.sections.hours")}>
                                {report ? <Bars rows={hourBars(report)} money={money} /> : <Skeleton className="h-40" />}
                            </Panel>
                            {!report || report.days.length > 1 ? (
                                <Panel title={t("reports.sections.days")}>
                                    {report ? <Bars rows={report.days.map((d) => ({ label: format.date(`${d.day}T12:00:00Z`), value: d.sales, count: d.orders }))} money={money} /> : <Skeleton className="h-40" />}
                                </Panel>
                            ) : null}
                            <Table title={t("reports.sections.products")} waiting={waiting} capped={Boolean(report && report.products.length >= 500)}
                                head={[t("reports.cols.name"), t("reports.cols.quantity"), t("reports.cols.gross")]}
                                rows={(report?.products ?? []).map((p) => [p.name, format.number(p.quantity), money(p.gross)])} />
                            <Table title={t("reports.sections.categories")} waiting={waiting}
                                head={[t("reports.cols.name"), t("reports.cols.quantity"), t("reports.cols.gross")]}
                                rows={(report?.categories ?? []).map((c) => [c.name || t("reports.none.category"), format.number(c.quantity), money(c.gross)])} />
                            <Table title={t("reports.sections.waiters")} waiting={waiting}
                                head={[t("reports.cols.name"), t("reports.kpi.checks"), t("reports.kpi.sales")]}
                                rows={(report?.waiters ?? []).map((w) => [withVenue(w.name || t("reports.none.waiter"), w.venue), format.number(w.orders), money(w.sales)])} />
                            <Table title={t("reports.sections.methods")} waiting={waiting}
                                head={[t("reports.cols.method"), t("reports.cols.count"), t("reports.cols.amount")]}
                                rows={(report?.methods ?? []).map((m) => [t(`pay.methods.${methodKey(m.method)}`), format.number(m.count), money(m.amount)])} />
                            <Table title={t("reports.sections.tipShares")} waiting={waiting}
                                head={[t("reports.cols.name"), t("reports.cols.shifts"), t("reports.cols.amount")]}
                                rows={(report?.tipShares ?? []).map((x) => [x.name, format.number(x.shifts), money(x.amount)])} />
                            <Table title={t("reports.sections.tables")} waiting={waiting}
                                head={[t("reports.cols.name"), t("reports.kpi.covers"), t("reports.kpi.sales")]}
                                rows={(report?.tables ?? []).map((x) => [withVenue(x.name || t("reports.none.table"), x.venue), format.number(x.covers), money(x.sales)])} />
                            <Table title={t("reports.sections.channels")} waiting={waiting}
                                head={[t("reports.cols.name"), t("reports.kpi.checks"), t("reports.kpi.sales")]}
                                rows={(report?.channels ?? []).map((x) => [channelName(x.key), format.number(x.orders), money(x.sales)])} />
                            <Table title={t("reports.sections.areas")} waiting={waiting}
                                head={[t("reports.cols.name"), t("reports.kpi.covers"), t("reports.kpi.sales")]}
                                rows={(report?.areas ?? []).map((x) => [withVenue(x.name || t("reports.none.area"), x.venue), format.number(x.covers), money(x.sales)])} />
                            <Table title={t("reports.sections.adjustments")} waiting={waiting}
                                head={[t("reports.cols.reason"), t("reports.cols.by"), t("reports.cols.amount")]}
                                rows={(report?.adjustments ?? []).map((a) => [`${t(`reports.kinds.${a.kind}`)} - ${a.reason || t("reports.none.reason")}`, a.by || t("reports.none.waiter"), `${format.number(a.count)} - ${money(a.amount)}`])} />
                            <Table title={t("reports.sections.voids")} waiting={waiting}
                                head={[t("reports.cols.reason"), t("reports.cols.by"), t("reports.cols.amount")]}
                                rows={(report?.voids ?? []).map((v) => [v.reason || t("reports.none.reason"), v.by || t("reports.none.waiter"), `${format.number(v.quantity)} - ${money(v.amount)}`])} />
                            <Table title={t("reports.sections.refunds")} waiting={waiting}
                                head={[t("reports.cols.kind"), t("reports.cols.reason"), t("reports.cols.amount")]}
                                rows={(report?.refunds ?? []).map((r) => [`${t(r.kind === "reopen" ? "reports.kinds.reopen" : "reports.kinds.refund")} - ${t(`pay.methods.${methodKey(r.method)}`)}`, r.reason || t("reports.none.reason"), money(r.amount)])} />
                        </div>
                    )}
                    {report ? <InvoiceBookPanel venueId={report.venue.id} preset={query.preset} from={query.from} to={query.to} zone={readerZone()} /> : null}
                    {updatedAt ? (
                        <p className={cn(settingType.small, "text-muted-foreground")} role="status">
                            {t("reports.updated", { time: format.time(updatedAt) })}
                        </p>
                    ) : null}
                </>
            )}
        </div>
    );
}

/**
 * The hours that had sales, from the first to the last in the order the
 * business day runs, so a bar that opens at 8 does not show the morning and
 * one that closes at 3 shows its night after its evening.
 */
function hourBars(report: SalesReport) {
    const first = report.hours.findIndex((h) => h.orders > 0);
    const last = report.hours.length - 1 - [...report.hours].reverse().findIndex((h) => h.orders > 0);
    const shown = first < 0 ? report.hours : report.hours.slice(first, last + 1);
    return shown.map((h) => ({ label: `${String(h.hour).padStart(2, "0")}:00`, value: h.sales, count: h.orders }));
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="flex min-w-0 flex-col gap-2 rounded-lg border p-3 sm:p-4">
            <h3 className="truncate text-base font-semibold" title={title}>{title}</h3>
            {children}
        </section>
    );
}

function Tile({ label, value, note, strong }: { label: string; value: string | undefined; note?: ReactNode; strong?: boolean }) {
    return (
        <div className={cn("flex min-w-0 flex-col gap-1 rounded-lg border p-3 sm:p-4", strong && "border-foreground/25")}>
            <span className="truncate text-sm text-muted-foreground" title={label}>{label}</span>
            {value === undefined ? <Skeleton className="h-7 w-24" /> : (
                <span className={cn("truncate font-semibold tabular-nums", strong ? "text-3xl" : "text-xl")} title={value}>{value}</span>
            )}
            {note ? <span className="line-clamp-2 whitespace-normal text-xs text-muted-foreground">{note}</span> : null}
        </div>
    );
}

function Line({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex min-w-0 items-center justify-between gap-3 border-b py-2 last:border-b-0">
            <dt className="min-w-0 truncate text-sm text-muted-foreground" title={label}>{label}</dt>
            <dd className="shrink-0 text-sm font-medium tabular-nums">{value}</dd>
        </div>
    );
}

function Bars({ rows, money }: { rows: ReadonlyArray<{ label: string; value: number; count: number }>; money: (cents: number) => string }) {
    const top = Math.max(1, ...rows.map((r) => r.value));
    return (
        <ul className="flex min-w-0 flex-col gap-1">
            {rows.map((row) => (
                <li key={row.label} className="grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-2 text-sm">
                    <span className="truncate tabular-nums text-muted-foreground" title={row.label}>{row.label}</span>
                    <span className="h-3 min-w-0 overflow-hidden rounded bg-muted" aria-hidden>
                        <span className="block h-full rounded bg-foreground/60" style={{ width: `${Math.round((Math.max(0, row.value) / top) * 100)}%` }} />
                    </span>
                    <span className="shrink-0 tabular-nums">{money(row.value)}</span>
                </li>
            ))}
        </ul>
    );
}

function Table(props: { title: string; head: readonly string[]; rows: ReadonlyArray<readonly string[]>; waiting: boolean; capped?: boolean }) {
    const t = useHospitalityT();
    const [all, setAll] = useState(false);
    const shown = useMemo(() => (all ? props.rows : props.rows.slice(0, FIRST_ROWS)), [all, props.rows]);
    if (!props.waiting && props.rows.length === 0) return null;
    return (
        <Panel title={props.title}>
            {props.waiting ? <Skeleton className="h-32" /> : (
                <>
                    <table className="w-full table-fixed text-sm">
                        <thead>
                            <tr className="text-xs text-muted-foreground">
                                {props.head.map((h, i) => (
                                    <th key={h} scope="col" className={cn("truncate py-1 font-normal", i === 0 ? "w-1/2 text-start" : "text-end")} title={h}>{h}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((row, r) => (
                                <tr key={`${row[0]}-${r}`} className="border-t">
                                    {row.map((cell, i) => (
                                        <td key={i} className={cn("truncate py-2", i === 0 ? "text-start" : "text-end tabular-nums")} title={cell}>{cell}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {props.rows.length > FIRST_ROWS ? (
                        <Button variant="ghost" className={cn(TOUCH, "self-start")} onClick={() => setAll(!all)}>
                            {all ? t("reports.showLess") : t("reports.showAll", { count: props.rows.length })}
                        </Button>
                    ) : null}
                    {props.capped ? <p className={cn(settingType.small, "text-muted-foreground")}>{t("reports.capped", { count: props.rows.length })}</p> : null}
                </>
            )}
        </Panel>
    );
}

