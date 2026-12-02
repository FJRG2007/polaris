/**
 * The time clock's rules (registro de jornada): clockings paired into working
 * days with their breaks, what may be clocked from where a person stands, a
 * forgotten clock-out flagged by the next day and not blocking the next
 * clock-in, a manager's corrections applied beside the clockings they correct,
 * the month's totals and the overtime per week against the weekly hours, and
 * the time a clocking kept offline counts at. Then the month on paper and in a
 * spreadsheet.
 */

import { describe, expect, it } from "vitest";
import {
    DEFAULT_WEEKLY_MINUTES,
    MISSING_AFTER_MS,
    OFFLINE_TRUST_MS,
    allowedKinds,
    clockedAt,
    durationText,
    effectiveEvents,
    monthWindow,
    stateAt,
    tagKind,
    typedWeeklyMinutes,
    workSpans,
    workerMonth,
    zonedInstant,
    type AmendmentRow,
    type ClockEventRow,
    type ClockKind
} from "@polaris-app/hospitality/src/model/clock";
import { clockSheets, escapeHtml, signedSheetHtml } from "@polaris-app/hospitality/src/model/clock-sheets";
import { sheetsToCsv } from "@polaris-app/hospitality/src/model/report-xlsx";

const ZONE = "Europe/Madrid";
const STAFF = "s-1";
const H = 3_600_000;
const M = 60_000;
const t = ((key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key)) as never;

/** A wall-clock time in Madrid. */
const at = (day: string, time: string) => zonedInstant(day, time, ZONE)!;

let seq = 0;
const ev = (kind: ClockKind, when: number, extra: Partial<ClockEventRow> = {}): ClockEventRow => ({ id: `e${++seq}`, staffId: STAFF, kind, at: when, ...extra });
const effective = (rows: ClockEventRow[], amendments: AmendmentRow[] = []) => effectiveEvents(rows, amendments);

describe("hospitality time clock: pairing", () => {
    it("pairs a clock-in with its clock-out and takes the breaks off the worked time", () => {
        const rows = [
            ev("in", at("2026-11-02", "09:00")),
            ev("breakStart", at("2026-11-02", "13:00")),
            ev("breakEnd", at("2026-11-02", "13:30")),
            ev("out", at("2026-11-02", "17:15"))
        ];
        const [span] = workSpans(effective(rows), at("2026-11-03", "09:00"));
        expect(span).toMatchObject({ start: at("2026-11-02", "09:00"), end: at("2026-11-02", "17:15"), missingOut: false, amended: false });
        expect(span!.breaks).toHaveLength(1);
        expect(span!.breakMs).toBe(30 * M);
        expect(durationText(span!.workedMs)).toBe("7:45");
    });

    it("closes a break left open when the person clocks out, and ignores clockings that make no sense", () => {
        const rows = [
            ev("breakEnd", at("2026-11-02", "08:00")),
            ev("in", at("2026-11-02", "09:00")),
            ev("breakStart", at("2026-11-02", "12:00")),
            ev("breakStart", at("2026-11-02", "12:10")),
            ev("out", at("2026-11-02", "12:30")),
            ev("out", at("2026-11-02", "12:31"))
        ];
        const spans = workSpans(effective(rows), at("2026-11-03", "09:00"));
        expect(spans).toHaveLength(1);
        expect(spans[0]!.breakMs).toBe(30 * M);
        expect(spans[0]!.workedMs).toBe(3 * H);
    });

    it("counts an open day so far while it is today", () => {
        const now = at("2026-11-02", "12:00");
        const [span] = workSpans(effective([ev("in", at("2026-11-02", "09:00"))]), now);
        expect(span).toMatchObject({ end: null, missingOut: false, workedMs: 3 * H });
    });
});

describe("hospitality time clock: what may be clocked", () => {
    it("offers only what makes sense from where a person stands", () => {
        expect(allowedKinds("off")).toEqual(["in"]);
        expect(allowedKinds("working")).toEqual(["breakStart", "out"]);
        expect(allowedKinds("onBreak")).toEqual(["breakEnd", "out"]);
        expect(tagKind("off")).toBe("in");
        expect(tagKind("working")).toBe("out");
        expect(tagKind("onBreak")).toBe("breakEnd");
    });

    it("reads where someone stood at any instant, later clockings aside", () => {
        const rows = effective([ev("in", at("2026-11-02", "09:00")), ev("breakStart", at("2026-11-02", "13:00")), ev("out", at("2026-11-02", "17:00"))]);
        expect(stateAt(rows, at("2026-11-02", "08:00")).state).toBe("off");
        expect(stateAt(rows, at("2026-11-02", "10:00"))).toMatchObject({ state: "working", spanStart: at("2026-11-02", "09:00") });
        expect(stateAt(rows, at("2026-11-02", "14:00")).state).toBe("onBreak");
        expect(stateAt(rows, at("2026-11-02", "18:00")).state).toBe("off");
    });
});

describe("hospitality time clock: a forgotten clock-out", () => {
    it("is flagged by the next day, counts nothing, and does not stop the next clock-in", () => {
        const start = at("2026-11-02", "10:00");
        const rows = effective([ev("in", start)]);
        expect(workSpans(rows, start + MISSING_AFTER_MS - M)[0]!.missingOut).toBe(false);
        const nextDay = start + MISSING_AFTER_MS;
        const [span] = workSpans(rows, nextDay);
        expect(span).toMatchObject({ missingOut: true, workedMs: 0, end: null });
        expect(stateAt(rows, nextDay)).toMatchObject({ state: "off", stale: true });
    });

    it("is flagged when the next clock-in comes first, and the new day pairs normally", () => {
        const rows = effective([ev("in", at("2026-11-02", "10:00")), ev("in", at("2026-11-03", "10:00")), ev("out", at("2026-11-03", "18:00"))]);
        const spans = workSpans(rows, at("2026-11-04", "09:00"));
        expect(spans.map((s) => s.missingOut)).toEqual([true, false]);
        expect(spans[1]!.workedMs).toBe(8 * H);
    });
});

describe("hospitality time clock: corrections", () => {
    it("moves, voids and adds beside the clockings, never changing them", () => {
        const inRow = ev("in", at("2026-11-02", "09:10"));
        const stray = ev("breakStart", at("2026-11-02", "11:00"));
        const rows = [inRow, stray];
        const amendments: AmendmentRow[] = [
            { id: "a1", staffId: STAFF, action: "move", targetId: inRow.id, kind: null, at: at("2026-11-02", "09:00"), createdAt: 1 },
            { id: "a2", staffId: STAFF, action: "void", targetId: stray.id, kind: null, at: stray.at, createdAt: 2 },
            { id: "a3", staffId: STAFF, action: "add", targetId: null, kind: "out", at: at("2026-11-02", "17:00"), createdAt: 3 },
            // A correction aimed at somebody else's clocking changes nothing.
            { id: "a4", staffId: "other", action: "void", targetId: inRow.id, kind: null, at: inRow.at, createdAt: 4 }
        ];
        const list = effective(rows, amendments);
        expect(list.map((e) => [e.kind, e.amended, e.originalAt])).toEqual([
            ["in", true, at("2026-11-02", "09:10")],
            ["out", true, null]
        ]);
        expect(rows[0]!.at).toBe(at("2026-11-02", "09:10"));
        const [span] = workSpans(list, at("2026-11-03", "09:00"));
        expect(span).toMatchObject({ workedMs: 8 * H, amended: true, missingOut: false, endId: "a3" });
    });

    it("closes a forgotten day with an added clock-out", () => {
        const start = at("2026-11-02", "10:00");
        const list = effective([ev("in", start)], [{ id: "fix", staffId: STAFF, action: "add", targetId: null, kind: "out", at: at("2026-11-02", "18:00"), createdAt: 1 }]);
        const [span] = workSpans(list, start + 3 * MISSING_AFTER_MS);
        expect(span).toMatchObject({ missingOut: false, workedMs: 8 * H });
    });
});

describe("hospitality time clock: the month", () => {
    it("files a night shift under the day it began, and counts overtime per week ending in the month", () => {
        const rows: ClockEventRow[] = [];
        // Monday 2 to Friday 6 November, 9 hours a day (45 h), and a night shift on Saturday 7th.
        for (const day of ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"]) rows.push(ev("in", at(day, "09:00")), ev("out", at(day, "18:00")));
        rows.push(ev("in", at("2026-11-07", "21:00")), ev("out", at("2026-11-08", "02:00")));
        // Friday 30 October counts for the week that ends on 1 November, in this month.
        rows.push(ev("in", at("2026-10-30", "09:00")), ev("out", at("2026-10-30", "19:00")));
        const spans = workSpans(effective(rows), at("2026-12-01", "09:00"));
        const month = workerMonth({ staffId: STAFF, name: "Ana", month: "2026-11", zone: ZONE, weeklyMinutes: DEFAULT_WEEKLY_MINUTES, spans });
        expect(month.days.map((d) => d.day)).toEqual(["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07"]);
        expect(month.days[5]!.spans[0]).toMatchObject({ startText: "21:00", endText: "02:00" });
        expect(durationText(month.workedMs)).toBe("50:00");
        expect(month.daysWorked).toBe(6);
        expect(month.weeks.map((w) => [w.from, w.to])).toEqual([
            ["2026-10-26", "2026-11-01"],
            ["2026-11-02", "2026-11-08"],
            ["2026-11-09", "2026-11-15"],
            ["2026-11-16", "2026-11-22"],
            ["2026-11-23", "2026-11-29"]
        ]);
        expect(durationText(month.weeks[0]!.workedMs)).toBe("10:00");
        expect(durationText(month.weeks[1]!.overtimeMs)).toBe("10:00");
        expect(durationText(month.overtimeMs)).toBe("10:00");
    });

    it("counts overtime against a person's own weekly hours, and the flags of the month", () => {
        const rows = [ev("in", at("2026-11-02", "09:00")), ev("out", at("2026-11-02", "15:00")), ev("in", at("2026-11-03", "09:00"), { verified: false })];
        const spans = workSpans(effective(rows), at("2026-11-10", "09:00"));
        const month = workerMonth({ staffId: STAFF, name: "Ana", month: "2026-11", zone: ZONE, weeklyMinutes: 5 * 60, spans });
        expect(durationText(month.overtimeMs)).toBe("1:00");
        expect(month).toMatchObject({ missing: 1, unverified: 1, daysWorked: 1 });
    });

    it("reads from the week before the month to a night after it", () => {
        const window = monthWindow("2026-11", ZONE);
        expect(window.start.toISOString()).toBe("2026-10-31T23:00:00.000Z");
        expect(window.end.toISOString()).toBe("2026-11-30T23:00:00.000Z");
        expect(window.from.getTime()).toBeLessThanOrEqual(at("2026-10-26", "00:00"));
        expect(window.to.getTime()).toBeGreaterThan(window.end.getTime());
    });
});

describe("hospitality time clock: when a clocking counts", () => {
    const received = Date.UTC(2026, 10, 2, 10, 0);
    it("is the server's time when sent live, whatever the device's clock says", () => {
        expect(clockedAt(received, received - 7 * M, undefined)).toEqual({ at: received, deviceAt: received - 7 * M });
    });

    it("is the device's time when it waited offline, never later than it arrived, and not believed too far back", () => {
        expect(clockedAt(received, received - 2 * H, received - 2 * H)).toEqual({ at: received - 2 * H, deviceAt: received - 2 * H });
        expect(clockedAt(received, received + H, received + H).at).toBe(received);
        expect(clockedAt(received, received - OFFLINE_TRUST_MS - M, received - OFFLINE_TRUST_MS - M)).toEqual({ at: received, deviceAt: received - OFFLINE_TRUST_MS - M });
    });
});

describe("hospitality time clock: typed values", () => {
    it("reads weekly hours with a comma or a dot", () => {
        expect(typedWeeklyMinutes("40")).toBe(2400);
        expect(typedWeeklyMinutes("37,5")).toBe(2250);
        expect(typedWeeklyMinutes("")).toBeNull();
        expect(typedWeeklyMinutes("abc")).toBe("bad");
        expect(typedWeeklyMinutes("200")).toBe("bad");
    });

    it("turns a wall-clock time at the venue into an instant", () => {
        expect(new Date(zonedInstant("2026-07-01", "09:30", ZONE)!).toISOString()).toBe("2026-07-01T07:30:00.000Z");
        expect(zonedInstant("2026-02-30", "09:30", ZONE)).toBeNull();
        expect(zonedInstant("2026-07-01", "25:00", ZONE)).toBeNull();
    });
});

describe("hospitality time clock: on paper and in a spreadsheet", () => {
    const rows = [ev("in", at("2026-11-02", "09:00")), ev("out", at("2026-11-02", "17:00"))];
    const worker = workerMonth({ staffId: STAFF, name: "<Ana> & \"Co\"", month: "2026-11", zone: ZONE, weeklyMinutes: 2400, spans: workSpans(effective(rows), at("2026-12-01", "00:00")) });
    const venue = { name: "Bar Sol", businessName: "Sol SL", taxId: "B12345678", zone: ZONE };

    it("writes every working day, the weeks and the corrections, names as text", () => {
        const sheets = clockSheets(
            { venue, month: "2026-11", workers: [worker], amendments: [{ name: "=cmd", action: "add", kind: "out", at: new Date(at("2026-11-02", "17:00")).toISOString(), reason: "forgot", authorName: "Marta", createdAt: new Date(at("2026-11-03", "10:00")).toISOString() }] },
            t
        );
        expect(sheets.map((s) => s.name)).toEqual(["clock.report.summary", "clock.report.entries", "clock.report.weeks", "clock.report.amendments"]);
        expect(sheets[1]!.rows[0]).toEqual([worker.name, "2026-11-02", "09:00", "17:00", "0:00", "8:00", ""]);
        expect(sheets[3]!.rows[0]![1]).toBe("2026-11-03 10:00");
        expect(sheetsToCsv(sheets)).toContain("'=cmd");
    });

    it("prints a sheet with every day of the month, the totals and both signature lines, escaped", () => {
        const html = signedSheetHtml(worker, venue, t, "es-ES");
        expect(html).toContain("&lt;Ana&gt; &amp; &quot;Co&quot;");
        expect(html).not.toContain("<Ana>");
        expect(html.match(/<tr/g)).toHaveLength(31);
        expect(html).toContain("clock.sheet.workerSign");
        expect(html).toContain("clock.sheet.companySign");
        expect(html).toContain("B12345678");
        expect(html).toContain("noviembre de 2026");
        expect(escapeHtml("'")).toBe("&#39;");
    });
});
