import { test } from "node:test";
import * as assert from "node:assert/strict";
import { collectReports, filingGuide, indexLedger, reportRow } from "./bug-ledger-index.mjs";

const readme = [
    "# Bug ledger",
    "",
    "<!-- bug-ledger:guide -->",
    "stale",
    "<!-- /bug-ledger:guide -->",
    "",
    "| ID | Title | Category | Area | Status | Location | Reported |",
    "|----|-------|----------|------|--------|----------|----------|",
    "| [BUG-0001](chat/BUG-0001-one.md) | One | chat | Chat | Fixed, watching | a.ts | 2026-11-21 |",
    "| [BUG-0003](calls/BUG-0003-three.md) | Three | calls | Calls | Fixed | c.ts | 2026-11-22 |",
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

test("a report's header becomes its row, linked, with its folder as the category", () => {
    assert.equal(
        reportRow("BUG-0002", report, "calls/BUG-0002-a-call.md"),
        "| [BUG-0002](calls/BUG-0002-a-call.md) | A call \\| drops | calls | Calls | Fixed | a/b.ts, c/d.ts | 2026-12-07 |"
    );
});

test("a header with fields missing still makes a row", () => {
    assert.equal(
        reportRow("BUG-0009", "# Something odd\n", "chat/BUG-0009-odd.md"),
        "| [BUG-0009](chat/BUG-0009-odd.md) | Something odd | chat | - | - | - | - |"
    );
});

test("front matter and bold fields are read too", () => {
    const front = "---\nid: BUG-0010\ntitle: From front matter\nstatus: fixed\narea: calls\nlocation: x/y.ts\nreported: 2026-12-01\n---\n";
    assert.equal(
        reportRow("BUG-0010", front, "calls/BUG-0010-f.md"),
        "| [BUG-0010](calls/BUG-0010-f.md) | From front matter | calls | calls | fixed | x/y.ts | 2026-12-01 |"
    );
    assert.ok(reportRow("BUG-0011", "# BUG-0011: T\n\n**Area:** Mail\n", "mail/BUG-0011-t.md").includes("| mail | Mail |"));
});

test("a report still at the top level is indexed as unsorted", () => {
    assert.equal(reportRow("BUG-0410", "# BUG-0410: Flat\n", "BUG-0410-flat.md"), "| [BUG-0410](BUG-0410-flat.md) | Flat | unsorted | - | - | - | - |");
});

test("a report moved to another folder keeps its row, with the link and category following", () => {
    const flat = readme.replace("[BUG-0001](chat/BUG-0001-one.md) | One | chat |", "[BUG-0001](BUG-0001-one.md) | One | unsorted |");
    const reports = new Map([["BUG-0001", { file: "chat/BUG-0001-one.md", source: "# BUG-0001: Renamed\n" }]]);
    const { text, added } = indexLedger(flat, reports);
    assert.deepEqual(added, []);
    assert.ok(text.includes("| [BUG-0001](chat/BUG-0001-one.md) | One | chat | Chat | Fixed, watching |"));
});

test("only reports without a row are added, after the rows already there", () => {
    const reports = new Map([
        ["BUG-0010", { file: "chat/BUG-0010-ten.md", source: "# BUG-0010: Ten\n" }],
        ["BUG-0001", { file: "chat/BUG-0001-one.md", source: "# BUG-0001: Renamed\n- Status: Regressed\n" }],
        ["BUG-0002", { file: "calls/BUG-0002-a-call.md", source: report }]
    ]);
    const { text, added } = indexLedger(readme, reports, ["calls", "chat"]);
    assert.deepEqual(added, ["BUG-0002", "BUG-0010"]);
    const rows = text.split("\n").filter((line) => line.startsWith("| [BUG-"));
    assert.deepEqual(rows.map((row) => row.slice(3, 11)), ["BUG-0001", "BUG-0003", "BUG-0002", "BUG-0010"]);
    assert.ok(text.includes("| [BUG-0001](chat/BUG-0001-one.md) | One | chat | Chat | Fixed, watching | a.ts | 2026-11-21 |"), "an existing row is never rewritten");
    assert.ok(text.endsWith("\n"));
});

test("the filing guide names the folders and the next free number", () => {
    const { text } = indexLedger(readme, new Map([["BUG-0003", { file: "calls/BUG-0003-three.md", source: "# x\n" }]]), ["calls", "chat"]);
    assert.ok(text.includes("`calls`, `chat`"));
    assert.ok(text.includes("**BUG-0004**"));
    assert.ok(!text.includes("stale"));
    assert.equal(indexLedger(readme, new Map(), []).text, indexLedger(indexLedger(readme, new Map(), []).text, new Map(), []).text, "a second run changes nothing");
    assert.ok(filingGuide(["a"], new Set(["BUG-0099"])).includes("**BUG-0100**"));
});

test("a follow-up file never stands in for the report it continues", () => {
    const reports = collectReports([
        ["desktop/BUG-0334-a-follow-up.md", "# BUG-0334 (continued): more\n"],
        ["desktop/BUG-0334-the-report.md", "# BUG-0334: The report\n- Status: Fixed\n"],
        ["desktop/BUG-0335-only-follow-up.md", "# BUG-0335 (continued): alone\n"]
    ]);
    assert.equal(reports.get("BUG-0334").source, "# BUG-0334: The report\n- Status: Fixed\n");
    assert.equal(reports.get("BUG-0334").file, "desktop/BUG-0334-the-report.md");
    assert.equal(reports.get("BUG-0335").source, "# BUG-0335 (continued): alone\n");
});

test("two reports under one number fail, naming both files", () => {
    assert.throws(
        () => collectReports([
            ["chat/BUG-0412-one.md", "# BUG-0412: One\n"],
            ["BUG-0412-two.md", "# BUG-0412: Two\n"]
        ]),
        /BUG-0412 is used by both chat\/BUG-0412-one\.md and BUG-0412-two\.md/
    );
});

test("the numbers two reports already shared stay accepted", () => {
    const reports = collectReports([
        ["accounts/BUG-0379-a.md", "# BUG-0379: A\n"],
        ["desktop/BUG-0379-b.md", "# BUG-0379: B\n"]
    ]);
    assert.equal(reports.size, 1);
});
