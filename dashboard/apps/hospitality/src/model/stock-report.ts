/**
 * The stock report: what the venue holds at cost now, and for a range of days
 * what was sold out of it, wasted, received, and what counts found against
 * what the stock said (the theoretical stock). As sheets for Excel or CSV,
 * through the same writer as the sales report.
 *
 * Pure.
 */

import { fromBase, type StockUnit } from "./stock-units";
import type { ReportSheet } from "./report-xlsx";
import type { HospitalityTranslator } from "../lib/i18n";

export interface StockReportRow {
    readonly itemId: string;
    readonly name: string;
    readonly unit: StockUnit;
    /** Base units (positive: what left, for consumption and waste). */
    readonly quantity: number;
    /** Cents. */
    readonly value: number;
}

export interface StockReport {
    readonly venue: { id: string; name: string; currency: string };
    readonly range: { from: string; to: string };
    /** Cents at cost right now. */
    readonly stockValue: number;
    readonly items: ReadonlyArray<StockReportRow>;
    readonly consumption: ReadonlyArray<StockReportRow>;
    readonly waste: ReadonlyArray<StockReportRow & { reason: string }>;
    readonly purchases: ReadonlyArray<StockReportRow>;
    /** Counted minus theoretical, per item (negative: missing). */
    readonly variance: ReadonlyArray<StockReportRow>;
    readonly totals: { consumption: number; waste: number; purchases: number; variance: number };
}

const money = (cents: number) => ({ cents });

export function stockSheets(report: StockReport, t: HospitalityTranslator): ReportSheet[] {
    const unit = (u: StockUnit) => t(`stock.unitShort.${u}`);
    const amount = (row: StockReportRow) => fromBase(row.quantity, row.unit);
    const header = [t("stock.report.item"), t("stock.report.quantity"), t("stock.report.unit"), t("stock.report.value")];
    const rows = (list: ReadonlyArray<StockReportRow>) => list.map((r) => [r.name, amount(r), unit(r.unit), money(r.value)]);
    return [
        { name: t("stock.report.onHand"), header, rows: rows(report.items) },
        { name: t("stock.report.consumption"), header, rows: rows(report.consumption) },
        { name: t("stock.report.waste"), header: [...header, t("stock.report.reason")], rows: report.waste.map((r) => [r.name, amount(r), unit(r.unit), money(r.value), r.reason]) },
        { name: t("stock.report.purchases"), header, rows: rows(report.purchases) },
        { name: t("stock.report.variance"), header, rows: rows(report.variance) }
    ];
}
