/**
 * The time clock's month on paper and in a spreadsheet.
 *
 * - `clockSheets`: the month as sheets (summary per person, every working day,
 *   the weeks with their overtime, the corrections with reason and author), for
 *   the workbook and the CSV the sales report already writes (`report-xlsx`).
 * - `signedSheetHtml`: one person's month as a printable page - every day of
 *   the month, the totals, and a line for the worker's and the company's
 *   signatures - the sheet a venue hands over to be signed and keeps.
 *
 * Times are the venue's wall clock, whoever reads them. Every name is escaped
 * (HTML) or written as text (sheets). Pure.
 */

import { addDays, localDay } from "./report-ranges";
import { durationText, nextMonth, wallTime, type AmendAction, type ClockKind, type WorkerMonth } from "./clock";
import type { ReportSheet } from "./report-xlsx";
import type { HospitalityTranslator } from "../lib/i18n";

export interface ClockSheetVenue {
    readonly name: string;
    readonly businessName: string;
    readonly taxId: string;
    readonly zone: string;
}

export interface ClockSheetAmendment {
    readonly name: string;
    readonly action: AmendAction;
    readonly kind: ClockKind | null;
    readonly at: string | null;
    readonly reason: string;
    readonly authorName: string;
    readonly createdAt: string;
}

export interface ClockSheetInput {
    readonly venue: ClockSheetVenue;
    readonly month: string;
    readonly workers: readonly WorkerMonth[];
    readonly amendments: readonly ClockSheetAmendment[];
}

/** "2026-11-03 09:05" on the venue's clock. */
function stamp(iso: string | null, zone: string): string {
    if (!iso) return "";
    const at = Date.parse(iso);
    return Number.isNaN(at) ? "" : `${localDay(at, zone)} ${wallTime(at, zone)}`;
}

function notes(span: WorkerMonth["days"][number]["spans"][number], t: HospitalityTranslator): string {
    const said: string[] = [];
    if (span.missingOut) said.push(t("clock.notes.missing"));
    else if (span.end === null) said.push(t("clock.notes.open"));
    if (span.amended) said.push(t("clock.notes.amended"));
    if (span.unverified) said.push(t("clock.notes.unverified"));
    return said.join("; ");
}

export function weeklyText(minutes: number): string {
    return durationText(minutes * 60_000);
}

/** The month's sheets, worded in the reader's language. */
export function clockSheets(input: ClockSheetInput, t: HospitalityTranslator): ReportSheet[] {
    const zone = input.venue.zone;
    return [
        {
            name: t("clock.report.summary"),
            header: [
                t("clock.cols.worker"),
                t("clock.cols.days"),
                t("clock.cols.worked"),
                t("clock.cols.breaks"),
                t("clock.cols.weekly"),
                t("clock.cols.overtime"),
                t("clock.cols.missing"),
                t("clock.cols.amended")
            ],
            rows: input.workers.map((w) => [w.name, w.daysWorked, durationText(w.workedMs), durationText(w.breakMs), weeklyText(w.weeklyMinutes), durationText(w.overtimeMs), w.missing, w.amended])
        },
        {
            name: t("clock.report.entries"),
            header: [t("clock.cols.worker"), t("clock.cols.day"), t("clock.cols.in"), t("clock.cols.out"), t("clock.cols.breaks"), t("clock.cols.worked"), t("clock.cols.notes")],
            rows: input.workers.flatMap((w) =>
                w.days.flatMap((d) => d.spans.map((s) => [w.name, d.day, s.startText, s.endText ?? "", durationText(s.breakMs), durationText(s.workedMs), notes(s, t)]))
            )
        },
        {
            name: t("clock.report.weeks"),
            header: [t("clock.cols.worker"), t("clock.cols.from"), t("clock.cols.to"), t("clock.cols.worked"), t("clock.cols.weekly"), t("clock.cols.overtime")],
            rows: input.workers.flatMap((w) => w.weeks.map((x) => [w.name, x.from, x.to, durationText(x.workedMs), durationText(x.expectedMs), durationText(x.overtimeMs)]))
        },
        {
            name: t("clock.report.amendments"),
            header: [t("clock.cols.worker"), t("clock.cols.madeAt"), t("clock.cols.change"), t("clock.cols.time"), t("clock.cols.reason"), t("clock.cols.by")],
            rows: input.amendments.map((a) => [a.name, stamp(a.createdAt, zone), amendmentText(a, t), stamp(a.at, zone), a.reason, a.authorName])
        }
    ];
}

/** "Added: clock out", "Moved", "Voided". */
export function amendmentText(a: Pick<ClockSheetAmendment, "action" | "kind">, t: HospitalityTranslator): string {
    if (a.action === "add") return t("clock.amend.added", { kind: t(`clock.kinds.${a.kind ?? "out"}`) });
    return t(a.action === "move" ? "clock.amend.moved" : "clock.amend.voided");
}

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

/** The month's name in the reader's language, "noviembre de 2026". */
export function monthLabel(month: string, locale: string): string {
    try {
        return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T12:00:00Z`));
    } catch {
        return month;
    }
}

/** "lun 3", the day of the month with its weekday, in the reader's language. */
export function dayLabel(day: string, locale: string): string {
    try {
        return new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
    } catch {
        return day;
    }
}

/**
 * One person's month as a page to print and sign: who and where, every day of
 * the month with its clock-in, clock-out, breaks and worked time (a day off is
 * a dash), the totals, and the signature lines.
 */
export function signedSheetHtml(worker: WorkerMonth, venue: ClockSheetVenue, t: HospitalityTranslator, locale: string): string {
    const e = escapeHtml;
    const byDay = new Map(worker.days.map((d) => [d.day, d]));
    const rows: string[] = [];
    const last = addDays(`${nextMonth(worker.month)}-01`, -1);
    for (let day = `${worker.month}-01`; day <= last; day = addDays(day, 1)) {
        const spans = byDay.get(day)?.spans ?? [];
        if (spans.length === 0) {
            rows.push(`<tr class="off"><td>${e(dayLabel(day, locale))}</td><td>-</td><td>-</td><td>-</td><td>-</td><td></td></tr>`);
            continue;
        }
        spans.forEach((s, i) => {
            const flagged = s.missingOut || s.amended || s.unverified;
            rows.push(
                `<tr><td>${i === 0 ? e(dayLabel(day, locale)) : ""}</td><td>${e(s.startText)}</td><td>${e(s.endText ?? "-")}</td><td>${e(durationText(s.breakMs))}</td><td>${e(durationText(s.workedMs))}</td><td>${flagged ? e(notes(s, t)) : ""}</td></tr>`
            );
        });
    }
    const company = venue.businessName.trim() || venue.name;
    return `<!doctype html>
<html lang="${e(locale)}"><head><meta charset="utf-8"><title>${e(t("clock.sheet.title"))} - ${e(worker.name)}</title>
<style>
@page { size: A4; margin: 14mm; }
body { font: 11px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #111; background: #fff; margin: 0; padding: 12px; }
h1 { font-size: 16px; margin: 0 0 8px; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 0 0 10px; }
dt { color: #555; } dd { margin: 0; font-weight: 600; }
table { width: 100%; border-collapse: collapse; }
th, td { border: 1px solid #bbb; padding: 3px 6px; text-align: start; }
th { background: #f1f1f1; }
td:nth-child(n+2):nth-child(-n+5) { font-variant-numeric: tabular-nums; }
tr.off td { color: #888; }
.totals { margin: 10px 0 0; }
.signs { display: grid; grid-template-columns: 1fr 1fr; gap: 32px; margin-top: 40px; }
.signs div { border-top: 1px solid #111; padding-top: 4px; }
.legal { margin-top: 18px; color: #555; font-size: 9px; }
</style></head><body>
<h1>${e(t("clock.sheet.title"))}</h1>
<dl>
<dt>${e(t("clock.sheet.company"))}</dt><dd>${e(company)}</dd>
<dt>${e(t("clock.sheet.taxId"))}</dt><dd>${e(venue.taxId || "-")}</dd>
<dt>${e(t("clock.sheet.workplace"))}</dt><dd>${e(venue.name)}</dd>
<dt>${e(t("clock.sheet.worker"))}</dt><dd>${e(worker.name)}</dd>
<dt>${e(t("clock.sheet.period"))}</dt><dd>${e(monthLabel(worker.month, locale))}</dd>
</dl>
<table><thead><tr><th>${e(t("clock.cols.day"))}</th><th>${e(t("clock.cols.in"))}</th><th>${e(t("clock.cols.out"))}</th><th>${e(t("clock.cols.breaks"))}</th><th>${e(t("clock.cols.worked"))}</th><th>${e(t("clock.cols.notes"))}</th></tr></thead>
<tbody>${rows.join("")}</tbody></table>
<dl class="totals">
<dt>${e(t("clock.cols.worked"))}</dt><dd>${e(durationText(worker.workedMs))}</dd>
<dt>${e(t("clock.cols.breaks"))}</dt><dd>${e(durationText(worker.breakMs))}</dd>
<dt>${e(t("clock.cols.weekly"))}</dt><dd>${e(weeklyText(worker.weeklyMinutes))}</dd>
<dt>${e(t("clock.cols.overtime"))}</dt><dd>${e(durationText(worker.overtimeMs))}</dd>
</dl>
<div class="signs"><div>${e(t("clock.sheet.workerSign"))}</div><div>${e(t("clock.sheet.companySign"))}</div></div>
<p class="legal">${e(t("clock.sheet.legal"))}</p>
</body></html>`;
}
