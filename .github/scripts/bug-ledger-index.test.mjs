import { test } from "node:test";
import * as assert from "node:assert/strict";
import { collectReports, indexLedger, reportRow } from "./bug-ledger-index.mjs";

const readme = [
    "# Bug ledger",
    "",
    "| ID | Title | Area | Status | Location | Reported |",
    "|----|-------|------|--------|----------|----------|",
    "| BUG-0001 | One | Chat | Fixed, watching | a.ts | 2026-11-21 |",
    "| BUG-0003 | Three | Calls | Fixed | c.ts | 2026-11-22 |",
    ""
].join("\n");

const report = [
    "# BUG-0002: A call | drops",
    "",
    "- Area: Calls",
    "- Status: Fixed",
    "- Reported: 2026-12-07, by the owner",
    "- Where: `a/b.ts` (`run`), `c/d.ts`",
    ""
].join("\n");

test("a report's header becomes its row", () => {
    assert.equal(reportRow("BUG-0002", report), "| BUG-0002 | A call \\| drops | Calls | Fixed | a/b.ts, c/d.ts | 2026-12-07 |");
});

test("a header with fields missing still makes a row", () => {
    assert.equal(reportRow("BUG-0009", "# Something odd\n"), "| BUG-0009 | Something odd | - | - | - | - |");
});

test("only reports without a row are added, after the rows already there", () => {
    const reports = new Map([["BUG-0010", "# BUG-0010: Ten\n"], ["BUG-0001","# BUG-0001: Renamed\n- Status: Regressed\n"], ["BUG-0002", report]]);
    const { text, added } = indexLedger(readme, reports);
    assert.deepEqual(added, ["BUG-0002", "BUG-0010"]);
    const rows = text.split("\n").filter((line) => line.startsWith("| BUG-"));
    assert.deepEqual(rows.map((row) => row.slice(2, 10)), ["BUG-0001", "BUG-0003", "BUG-0002", "BUG-0010"]);
    assert.ok(text.includes("| BUG-0001 | One | Chat | Fixed, watching | a.ts | 2026-11-21 |"), "an existing row is never rewritten");
    assert.ok(text.endsWith("\n"));
});

test("nothing to add leaves the file untouched", () => {
    const { text, added } = indexLedger(readme, new Map([["BUG-0003", "# x\n"]]));
    assert.deepEqual(added, []);
    assert.equal(text, readme);
});

test("a follow-up file never stands in for the report it continues", () => {
    const reports = collectReports([
        ["BUG-0334-a-follow-up.md", "# BUG-0334 (continued): more\n"],
        ["BUG-0334-the-report.md", "# BUG-0334: The report\n- Status: Fixed\n"],
        ["BUG-0335-only-follow-up.md", "# BUG-0335 (continued): alone\n"]
    ]);
    assert.equal(reports.get("BUG-0334"), "# BUG-0334: The report\n- Status: Fixed\n");
    assert.equal(reports.get("BUG-0335"), "# BUG-0335 (continued): alone\n");
});
