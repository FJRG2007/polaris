"use client";

/**
 * Every stock movement, newest first, a page at a time (sales, waste,
 * deliveries, adjustments and counts, each with who and why), and the stock
 * report: value now, consumption, waste, purchases and what counts found
 * against the theoretical stock, for a period, to Excel or CSV.
 */

import { Download, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, EmptyState, Input, Select, Skeleton, cn, settingType, useToast } from "@polaris/ui";
import { TOUCH } from "./touch";
import { LoadFailed } from "./states";
import { useHospitalityFormat } from "./format";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { ItemPicker, download, useQuantity, type PickedItem } from "./stock-shared";
import { readMovementsAction, readStockReportAction } from "../actions/stock";
import { MOVEMENT_KINDS, type MovementKind } from "../model/stock";
import { REPORT_PRESETS, validDay, type ReportPreset } from "../model/report-ranges";
import { sheetsToCsv, sheetsToXlsx } from "../model/report-xlsx";
import { stockSheets, type StockReport, type StockReportRow } from "../model/stock-report";
import type { MovementView, StockVenue } from "../lib/stock";

function kindTone(kind: string) {
    return kind === "purchase" ? "success" : kind === "waste" ? "danger" : kind === "count" ? "warning" : kind === "adjust" ? "primary" : "neutral";
}

function knownKind(kind: string): MovementKind {
    return MOVEMENT_KINDS.find((k) => k === kind) ?? "adjust";
}

export function MovementsSection({ venueId }: { venueId: string | null }) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const qty = useQuantity();
    const [kind, setKind] = useState<MovementKind | "">("");
    const [item, setItem] = useState<PickedItem | null>(null);
    const [rows, setRows] = useState<MovementView[] | undefined>(undefined);
    const [venue, setVenue] = useState<StockVenue | null>(null);
    const [more, setMore] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const [none, setNone] = useState(false);
    const load = useCallback((before: string | null) => {
        unwrap(() => readMovementsAction({ venueId, kind, itemId: item?.id ?? null, before, take: 50 }), t("errors.loadFailed"))
            .then((answer) => {
                setFailed(null);
                if (!answer.view) return setNone(true);
                setVenue(answer.view.venue);
                setMore(answer.view.more);
                setRows((was) => (before ? [...(was ?? []), ...answer.view!.movements] : answer.view!.movements));
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [venueId, kind, item, t]);
    useEffect(() => load(null), [load]);
    if (none) return <EmptyState title={t("stock.noVenue")} description={t("stock.noVenueHint")} />;
    if (failed && rows === undefined) return <LoadFailed message={failed} onRetry={() => load(null)} />;
    return (
        <section className="flex min-w-0 flex-col gap-4" aria-label={t("stock.section.movements")}>
            <header className="min-w-0">
                <h2 className="truncate text-lg font-semibold">{t("stock.movements.title")}</h2>
                <p className={cn(settingType.small, "text-muted-foreground")}>{t("stock.movements.hint")}</p>
            </header>
            <div className="flex min-w-0 flex-wrap items-start gap-2">
                <Select className="w-44" value={kind} onValueChange={(v) => setKind(v as MovementKind | "")} options={[{ value: "", label: t("stock.movements.allKinds") }, ...MOVEMENT_KINDS.map((k) => ({ value: k, label: t(`stock.kinds.${k}`) }))]} aria-label={t("stock.move.kind")} />
                {item ? (
                    <Button variant="outline" className={TOUCH} onClick={() => setItem(null)} aria-label={t("stock.movements.clearItem", { name: item.name })}>
                        <span className="max-w-48 truncate">{item.name}</span> <X aria-hidden />
                    </Button>
                ) : (
                    <div className="min-w-0 flex-1 basis-56"><ItemPicker value="" onPick={setItem} label={t("stock.movements.forItem")} /></div>
                )}
            </div>
            {rows === undefined ? <Skeleton className="h-40 w-full" /> : rows.length === 0 ? (
                <EmptyState title={t("stock.movements.none")} />
            ) : (
                <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                    {rows.map((m) => (
                        <li key={m.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
                            <div className="min-w-0 flex-1">
                                <p className="flex min-w-0 items-center gap-2">
                                    <span className="truncate font-medium" title={m.itemName}>{m.itemName}</span>
                                    <Badge variant={kindTone(m.kind)} className="shrink-0">{t(`stock.kinds.${knownKind(m.kind)}`)}</Badge>
                                </p>
                                <p className={cn(settingType.small, "truncate text-muted-foreground")}>{[format.dateTime(m.at), m.byName, m.reason].filter(Boolean).join(" - ")}</p>
                            </div>
                            <div className="shrink-0 text-end">
                                <p className={cn("font-medium tabular-nums", m.quantity < 0 ? "text-destructive" : "text-emerald-700 dark:text-emerald-400")}>{m.quantity > 0 ? "+" : ""}{qty(m.quantity, m.unit)}</p>
                                <p className={cn(settingType.small, "tabular-nums text-muted-foreground")}>{format.money(m.value, venue?.currency ?? "EUR")}</p>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {more && rows && rows.length > 0 ? (
                <Button variant="outline" className={cn(TOUCH, "self-center")} onClick={() => load(rows[rows.length - 1]!.at)}>{t("stock.movements.older")}</Button>
            ) : null}
        </section>
    );
}

interface Query {
    readonly preset: ReportPreset;
    readonly from?: string;
    readonly to?: string;
}

const FIRST_ROWS = 8;

export function StockReportSection({ venueId }: { venueId: string | null }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const [query, setQuery] = useState<Query>(() => readCache<Query>("stock:report") ?? { preset: "last7" });
    const [draft, setDraft] = useState({ from: query.from ?? "", to: query.to ?? "" });
    const [report, setReport] = useState<StockReport | null | undefined>(undefined);
    const [failed, setFailed] = useState<string | null>(null);
    const load = useCallback(() => {
        writeCache("stock:report", query);
        unwrap(() => readStockReportAction({ venueId, ...query, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }), t("errors.loadFailed"))
            .then((answer) => (setFailed(null), setReport(answer.report)))
            .catch((caught: Error) => setFailed(caught.message));
    }, [venueId, query, t]);
    useEffect(load, [load]);
    if (report === null) return <EmptyState title={t("stock.noVenue")} description={t("stock.noVenueHint")} />;
    const money = (cents: number) => format.money(cents, report?.venue.currency ?? "EUR");
    const pick = (preset: ReportPreset) => {
        if (preset !== "custom") return setQuery({ preset });
        const today = new Date().toISOString().slice(0, 10);
        const from = validDay(draft.from) ? draft.from : today;
        const to = validDay(draft.to) && draft.to >= from ? draft.to : from;
        setDraft({ from, to });
        setQuery({ preset, from, to });
    };
    const typeDay = (field: "from" | "to", value: string) => {
        const next = { ...draft, [field]: value };
        setDraft(next);
        if (validDay(next.from) && validDay(next.to) && next.from <= next.to) setQuery({ preset: "custom", from: next.from, to: next.to });
    };
    const exportAs = async (kind: "csv" | "xlsx") => {
        if (!report) return;
        try {
            const sheets = stockSheets(report, t);
            const name = t("stock.report.file", { from: report.range.from, to: report.range.to });
            if (kind === "csv") download(`${name}.csv`, sheetsToCsv(sheets));
            else download(`${name}.xlsx`, await sheetsToXlsx(sheets));
        } catch (caught) {
            toast.show({ title: t("errors.generic"), body: caught instanceof Error ? caught.message : undefined });
        }
    };
    return (
        <section className="flex min-w-0 flex-col gap-4" aria-label={t("stock.section.report")}>
            <header className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                    <h2 className="truncate text-lg font-semibold">{t("stock.report.title")}</h2>
                    <p className={cn(settingType.small, "truncate text-muted-foreground")}>{report ? report.venue.name : " "}</p>
                </div>
                <Button className={TOUCH} data-primary-action disabled={!report} onClick={() => void exportAs("xlsx")}><Download aria-hidden /> {t("reports.excel")}</Button>
                <Button className={TOUCH} variant="outline" disabled={!report} onClick={() => void exportAs("csv")}><Download aria-hidden /> {t("reports.csv")}</Button>
            </header>
            <div className="flex min-w-0 max-w-full gap-1 self-start overflow-x-auto overscroll-x-contain rounded-lg bg-muted/60 p-1" role="group" aria-label={t("reports.period")}>
                {REPORT_PRESETS.map((preset) => (
                    <Button key={preset} variant="ghost" aria-pressed={query.preset === preset} className={cn(TOUCH, "shrink-0", query.preset === preset && "bg-background text-foreground shadow-sm hover:bg-background")} onClick={() => pick(preset)}>
                        {t(`reports.presets.${preset}`)}
                    </Button>
                ))}
            </div>
            {query.preset === "custom" ? (
                <div className="grid min-w-0 grid-cols-2 gap-3 sm:max-w-md">
                    <label className="flex min-w-0 flex-col gap-1 text-sm">{t("reports.from")}<Input type="date" value={draft.from} onChange={(e) => typeDay("from", e.target.value)} /></label>
                    <label className="flex min-w-0 flex-col gap-1 text-sm">{t("reports.to")}<Input type="date" value={draft.to} onChange={(e) => typeDay("to", e.target.value)} /></label>
                </div>
            ) : null}
            {failed && report === undefined ? <LoadFailed message={failed} onRetry={load} /> : (
                <>
                    <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-5">
                        <Tile label={t("stock.report.stockValue")} value={report ? money(report.stockValue) : null} />
                        <Tile label={t("stock.report.consumption")} value={report ? money(report.totals.consumption) : null} />
                        <Tile label={t("stock.report.waste")} value={report ? money(report.totals.waste) : null} />
                        <Tile label={t("stock.report.purchases")} value={report ? money(report.totals.purchases) : null} />
                        <Tile label={t("stock.report.variance")} value={report ? money(report.totals.variance) : null} warn={(report?.totals.variance ?? 0) < 0} />
                    </div>
                    {report ? (
                        <>
                            <RowList title={t("stock.report.consumption")} rows={report.consumption} money={money} />
                            <RowList title={t("stock.report.waste")} rows={report.waste} money={money} reasons />
                            <RowList title={t("stock.report.variance")} rows={report.variance} money={money} />
                            <RowList title={t("stock.report.purchases")} rows={report.purchases} money={money} />
                        </>
                    ) : null}
                </>
            )}
        </section>
    );
}

function Tile({ label, value, warn }: { label: string; value: string | null; warn?: boolean }) {
    return (
        <div className="min-w-0 rounded-lg border p-3">
            <p className={cn(settingType.small, "truncate text-muted-foreground")} title={label}>{label}</p>
            {value === null ? <Skeleton className="h-7 w-24" /> : <p className={cn("truncate text-lg font-semibold tabular-nums", warn && "text-destructive")}>{value}</p>}
        </div>
    );
}

function RowList({ title, rows, money, reasons }: { title: string; rows: ReadonlyArray<StockReportRow & { reason?: string }>; money: (cents: number) => string; reasons?: boolean }) {
    const t = useHospitalityT();
    const qty = useQuantity();
    const [all, setAll] = useState(false);
    const shown = all ? rows : rows.slice(0, FIRST_ROWS);
    return (
        <section className="flex min-w-0 flex-col gap-2" aria-label={title}>
            <h3 className="font-medium">{title}</h3>
            {rows.length === 0 ? <p className="text-sm text-muted-foreground">{t("stock.report.empty")}</p> : (
                <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                    {shown.map((r, i) => (
                        <li key={`${r.itemId}:${r.reason ?? ""}:${i}`} className="flex min-w-0 items-center gap-2 px-3 py-2 text-sm">
                            <span className="min-w-0 flex-1 truncate" title={r.name}>{r.name}{reasons && r.reason ? <span className="text-muted-foreground"> - {r.reason}</span> : null}</span>
                            <span className="shrink-0 tabular-nums text-muted-foreground">{qty(r.quantity, r.unit)}</span>
                            <span className={cn("w-24 shrink-0 text-end tabular-nums", r.value < 0 && "text-destructive")}>{money(r.value)}</span>
                        </li>
                    ))}
                </ul>
            )}
            {rows.length > FIRST_ROWS ? <Button variant="ghost" className={cn(TOUCH, "self-start")} onClick={() => setAll(!all)}>{all ? t("stock.report.fewer") : t("stock.report.all", { count: rows.length })}</Button> : null}
        </section>
    );
}
