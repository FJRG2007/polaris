/**
 * A sales report as a workbook (one sheet per section) or as one CSV (the
 * same sections one under another, a blank line between). Amounts go out in
 * the currency's units with two decimals - as numbers in the workbook, so a
 * sum in Excel works, and with a dot in the CSV - and every name is written as
 * text, so a product called "=1+1" never becomes a formula.
 *
 * Across venues, every sheet carries a venue and a currency column: one row
 * per venue and grouping, never an amount added across two currencies. The
 * sheet of totals is per currency, after one line per venue.
 *
 * The workbook loader is fetched only when someone exports. Pure otherwise.
 */

import { csvCell } from "./catalog-csv";
import { methodKey } from "./till-schemas";
import type { SalesReport } from "./report-shape";
import type { AllVenuesReport } from "./report-venues";
import { CHANNELS, type Channel } from "./availability";
import type { HospitalityTranslator } from "../lib/i18n";

/** Text, a plain count, or an amount in cents. */
export type ReportCell = string | number | { readonly cents: number };

export interface ReportSheet {
    readonly name: string;
    readonly header: readonly string[];
    readonly rows: ReadonlyArray<readonly ReportCell[]>;
}

const money = (cents: number): ReportCell => ({ cents });

/** The report's sections as sheets, worded in the reader's language. */
export function reportSheets(report: SalesReport, t: HospitalityTranslator): ReportSheet[] {
    const s = report.totals;
    const name = (value: string | null, none: Parameters<HospitalityTranslator>[0]) => value || t(none);
    const buckets = (rows: SalesReport["waiters"], none: Parameters<HospitalityTranslator>[0]) =>
        rows.map((row) => [name(row.name, none), row.orders, row.covers, money(row.sales)]);
    const bucketHeader = [t("reports.cols.name"), t("reports.kpi.checks"), t("reports.kpi.covers"), t("reports.kpi.sales")];
    return [
        {
            name: t("reports.title"),
            header: [t("reports.cols.name"), t("reports.cols.amount")],
            rows: [
                [t("reports.period"), `${report.range.from} - ${report.range.to}`],
                [t("reports.kpi.sales"), money(s.sales)],
                [t("reports.kpi.net"), money(s.net)],
                [t("reports.kpi.checks"), s.orders],
                [t("reports.kpi.covers"), s.covers],
                [t("reports.kpi.averageCheck"), money(s.averageCheck)],
                [t("reports.kpi.perCover"), money(s.perCover)],
                [t("reports.kpi.tips"), money(s.tips)],
                [t("reports.tips.cash"), money(s.tipsCash ?? 0)],
                [t("reports.tips.card"), money(s.tipsCard ?? 0)],
                [t("reports.totals.gross"), money(s.gross)],
                [t("reports.totals.discounts"), money(s.discounts)],
                [t("reports.totals.comps"), money(s.comps)],
                [t("reports.totals.promotions"), money(s.promotions ?? 0)],
                [t("reports.totals.surcharges"), money(s.surcharges ?? 0)],
                [t("reports.totals.service"), money(s.service ?? 0)],
                [t("reports.totals.voids"), money(s.voids.amount)],
                [t("reports.totals.refunds"), money(s.refunds)],
                [t("reports.totals.reopened"), money(s.reopened)],
                [t("reports.totals.walkouts"), money(s.walkouts.lost)],
                [t("reports.totals.remakes"), s.remakes.quantity]
            ]
        },
        {
            name: t("reports.sections.hours"),
            header: [t("reports.cols.hour"), t("reports.kpi.checks"), t("reports.kpi.sales")],
            rows: report.hours.map((h) => [`${String(h.hour).padStart(2, "0")}:00`, h.orders, money(h.sales)])
        },
        {
            name: t("reports.sections.days"),
            header: [t("reports.cols.day"), t("reports.kpi.checks"), t("reports.kpi.covers"), t("reports.kpi.sales")],
            rows: report.days.map((d) => [d.day, d.orders, d.covers, money(d.sales)])
        },
        {
            name: t("reports.sections.products"),
            header: [t("reports.cols.name"), t("reports.sections.categories"), t("reports.cols.quantity"), t("reports.cols.gross")],
            rows: report.products.map((p) => [p.name, name(p.category, "reports.none.category"), p.quantity, money(p.gross)])
        },
        {
            name: t("reports.sections.categories"),
            header: [t("reports.cols.name"), t("reports.cols.quantity"), t("reports.cols.gross")],
            rows: report.categories.map((c) => [name(c.name, "reports.none.category"), c.quantity, money(c.gross)])
        },
        { name: t("reports.sections.waiters"), header: bucketHeader, rows: buckets(report.waiters, "reports.none.waiter") },
        { name: t("reports.sections.tables"), header: bucketHeader, rows: buckets(report.tables, "reports.none.table") },
        { name: t("reports.sections.areas"), header: bucketHeader, rows: buckets(report.areas, "reports.none.area") },
        {
            name: t("reports.sections.channels"),
            header: bucketHeader,
            rows: (report.channels ?? []).map((b) => [CHANNELS.includes(b.key as Channel) ? t(`reports.channels.${b.key as Channel}`) : (b.key ?? ""), b.orders, b.covers, money(b.sales)])
        },
        {
            name: t("reports.sections.methods"),
            header: [t("reports.cols.method"), t("reports.cols.count"), t("reports.cols.amount"), t("reports.kpi.tips")],
            rows: report.methods.map((m) => [t(`pay.methods.${methodKey(m.method)}`), m.count, money(m.amount), money(m.tips)])
        },
        {
            name: t("reports.sections.adjustments"),
            header: [t("reports.cols.kind"), t("reports.cols.reason"), t("reports.cols.by"), t("reports.cols.count"), t("reports.cols.amount")],
            rows: report.adjustments.map((a) => [t(`reports.kinds.${a.kind}`), name(a.reason, "reports.none.reason"), name(a.by, "reports.none.waiter"), a.count, money(a.amount)])
        },
        {
            name: t("reports.sections.voids"),
            header: [t("reports.cols.reason"), t("reports.cols.by"), t("reports.cols.count"), t("reports.cols.quantity"), t("reports.cols.amount")],
            rows: report.voids.map((v) => [name(v.reason, "reports.none.reason"), name(v.by, "reports.none.waiter"), v.count, v.quantity, money(v.amount)])
        },
        {
            name: t("reports.sections.refunds"),
            header: [t("reports.cols.kind"), t("reports.cols.method"), t("reports.cols.reason"), t("reports.cols.count"), t("reports.cols.amount")],
            rows: report.refunds.map((r) => [
                t(r.kind === "reopen" ? "reports.kinds.reopen" : "reports.kinds.refund"),
                t(`pay.methods.${methodKey(r.method)}`),
                name(r.reason, "reports.none.reason"),
                r.count,
                money(r.amount)
            ])
        },
        {
            name: t("reports.sections.tipShares"),
            header: [t("reports.cols.name"), t("reports.cols.shifts"), t("reports.cols.amount")],
            rows: (report.tipShares ?? []).map((x) => [x.name, x.shifts, money(x.amount)])
        }
    ];
}

/**
 * The report across venues as sheets: one line per venue, the totals per
 * currency, then every section with each venue's own rows under a venue and a
 * currency column, in the same order as one venue's export.
 */
export function allVenuesSheets(all: AllVenuesReport, t: HospitalityTranslator): ReportSheet[] {
    const venue = t("reports.cols.venue");
    const currency = t("reports.cols.currency");
    const lines: ReportSheet = {
        name: t("reports.sections.venues"),
        header: [venue, currency, t("reports.period"), t("reports.kpi.checks"), t("reports.kpi.covers"), t("reports.kpi.sales"), t("reports.kpi.net"), t("reports.kpi.tips"), t("reports.kpi.averageCheck")],
        rows: all.venues.map((v) => [v.name, v.currency, `${v.from} - ${v.to}`, v.orders, v.covers, money(v.sales), money(v.net), money(v.tips), money(v.averageCheck)])
    };
    const totals = all.currencies.map((group) => ({ currency: group.currency, sheet: reportSheets(group.report, t)[0]! }));
    const first = totals[0]?.sheet;
    const perCurrency: ReportSheet = {
        name: t("reports.sections.totals"),
        header: [currency, ...(first?.header ?? [])],
        rows: totals.flatMap(({ currency: code, sheet }) => sheet.rows.map((row) => [code, ...row]))
    };
    const each = all.reports.map((r) => ({ r, sheets: reportSheets(r, t) }));
    // Each venue's own summary is the per-venue table above; its sections follow, venue by venue.
    const sections = (each[0]?.sheets ?? []).slice(1).map((sheet, i) => ({
        name: sheet.name,
        header: [venue, currency, ...sheet.header],
        rows: each.flatMap(({ r, sheets }) => (sheets[i + 1]?.rows ?? []).map((row) => [r.venue.name, r.venue.currency, ...row]))
    }));
    return [lines, perCurrency, ...sections];
}

/** Cents as "12.34" (or "-0.50"), exact: no floating point on the way. */
export function centsText(cents: number): string {
    const sign = cents < 0 ? "-" : "";
    const abs = Math.abs(Math.trunc(cents));
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function csvValue(cell: ReportCell): string {
    if (typeof cell === "number") return String(cell);
    if (typeof cell === "string") return csvCell(cell);
    return centsText(cell.cents);
}

/** Every sheet one under another: its name, its header, its rows, then a blank line. UTF-8 with a BOM for Excel. */
export function sheetsToCsv(sheets: readonly ReportSheet[]): string {
    const lines: string[] = [];
    for (const sheet of sheets) {
        if (lines.length > 0) lines.push("");
        lines.push(csvCell(sheet.name));
        lines.push(sheet.header.map(csvCell).join(","));
        for (const row of sheet.rows) lines.push(row.map(csvValue).join(","));
    }
    return `﻿${lines.join("\r\n")}\r\n`;
}

type Xlsx = typeof import("xlsx");

/** A sheet name Excel accepts: no []:*?/\, at most 31 characters, unique in the book. */
function sheetName(raw: string, taken: Set<string>): string {
    const base = raw.replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31) || "Sheet";
    let candidate = base;
    for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${base.slice(0, 28)} ${n}`;
    taken.add(candidate.toLowerCase());
    return candidate;
}

export async function sheetsToXlsx(sheets: readonly ReportSheet[], xlsx?: Xlsx): Promise<Uint8Array> {
    const lib = xlsx ?? (await import("xlsx"));
    const book = lib.utils.book_new();
    const taken = new Set<string>();
    for (const sheet of sheets) {
        const cells = [
            sheet.header.map((v) => ({ t: "s", v })),
            ...sheet.rows.map((row) =>
                row.map((cell) =>
                    typeof cell === "string" ? { t: "s", v: cell }
                    : typeof cell === "number" ? { t: "n", v: cell }
                    : { t: "n", v: cell.cents / 100, z: "#,##0.00" }
                )
            )
        ];
        lib.utils.book_append_sheet(book, lib.utils.aoa_to_sheet(cells), sheetName(sheet.name, taken));
    }
    return new Uint8Array(lib.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}
