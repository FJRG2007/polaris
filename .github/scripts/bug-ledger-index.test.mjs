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
    const reports = new Map([["BUG-0001", [{ file: "chat/BUG-0001-one.md", source: "# BUG-0001: Renamed\n" }]]]);
    const { text, added } = indexLedger(flat, reports);
    assert.deepEqual(added, []);
    assert.ok(text.includes("| [BUG-0001](chat/BUG-0001-one.md) | One | chat | Chat | Fixed, watching |"));
});

test("only reports without a row are added, after the rows already there", () => {
    const reports = new Map([
        ["BUG-0010", [{ file: "chat/BUG-0010-ten.md", source: "# BUG-0010: Ten\n" }]],
        ["BUG-0001", [{ file: "chat/BUG-0001-one.md", source: "# BUG-0001: Renamed\n- Status: Regressed\n" }]],
        ["BUG-0002", [{ file: "calls/BUG-0002-a-call.md", source: report }]]
    ]);
    const { text, added } = indexLedger(readme, reports, ["calls", "chat"]);
    assert.deepEqual(added, ["BUG-0002", "BUG-0010"]);
    const rows = text.split("\n").filter((line) => line.startsWith("| [BUG-"));
    assert.deepEqual(rows.map((row) => row.slice(3, 11)), ["BUG-0001", "BUG-0003", "BUG-0002", "BUG-0010"]);
    assert.ok(text.includes("| [BUG-0001](chat/BUG-0001-one.md) | One | chat | Chat | Fixed, watching | a.ts | 2026-11-21 |"), "an existing row is never rewritten");
    assert.ok(text.endsWith("\n"));
});

test("the filing guide names the folders and the next free number", () => {
    const { text } = indexLedger(readme, new Map([["BUG-0003", [{ file: "calls/BUG-0003-three.md", source: "# x\n" }]]]), ["calls", "chat"]);
    assert.ok(text.includes("`calls`, `chat`"));
    assert.ok(text.includes("**BUG-0004**"));
    assert.ok(!text.includes("stale"));
    for (const field of ["# BUG-NNNN: <title>", "- Area:", "- Status:", "- Reported:", "- Where:"]) assert.ok(text.includes(`\`${field}\``), field);
    assert.ok(text.includes("change its row by hand"));
    assert.equal(indexLedger(readme, new Map(), []).text, indexLedger(indexLedger(readme, new Map(), []).text, new Map(), []).text, "a second run changes nothing");
    assert.ok(filingGuide(["a"], new Set(["BUG-0099"])).includes("**BUG-0100**"));
});

test("a follow-up file never stands in for the report it continues", () => {
    const reports = collectReports([
        ["desktop/BUG-0334-a-follow-up.md", "# BUG-0334 (continued): more\n"],
        ["desktop/BUG-0334-the-report.md", "# BUG-0334: The report\n- Status: Fixed\n"],
        ["desktop/BUG-0335-only-follow-up.md", "# BUG-0335 (continued): alone\n"]
    ]);
    assert.equal(reports.get("BUG-0334")[0].source, "# BUG-0334: The report\n- Status: Fixed\n");
    assert.equal(reports.get("BUG-0334")[0].file, "desktop/BUG-0334-the-report.md");
    assert.equal(reports.get("BUG-0334").length, 1);
    assert.equal(reports.get("BUG-0335")[0].source, "# BUG-0335 (continued): alone\n");
});

const titled = (file, title) => [file, `# ${file.match(/BUG-\d+/)[0]}: ${title}\n`];
const three = titled("calls/BUG-0003-three.md", "Three");
const rowsOf = (text, id) => text.split("\n").filter((line) => line.startsWith(`| [${id}]`));

test("a renamed report keeps its row, in its folder or in another", () => {
    for (const [file, category] of [["chat/BUG-0001-two.md", "chat"], ["calls/BUG-0001-two.md", "calls"]]) {
        const { text, added, warnings } = indexLedger(readme, collectReports([titled(file, "New words"), three]));
        assert.deepEqual([added, warnings], [[], []]);
        assert.deepEqual(rowsOf(text, "BUG-0001"), [`| [BUG-0001](${file}) | One | ${category} | Chat | Fixed, watching | a.ts | 2026-11-21 |`]);
    }
});

test("the second report of a number two rows share can be moved or renamed", () => {
    const second = "| [BUG-0001](mail/BUG-0001-other.md) | Other | mail | Mail | Open | b.ts | 2026-11-23 |";
    const shared = readme.replace("| [BUG-0003]", () => `${second}\n| [BUG-0003]`);
    for (const file of ["polar/BUG-0001-other.md", "polar/BUG-0001-renamed.md"]) {
        const { text, added, warnings } = indexLedger(shared, collectReports([titled("chat/BUG-0001-one.md", "One"), titled(file, "Other"), three]));
        assert.deepEqual([added, warnings], [[], []]);
        assert.deepEqual(rowsOf(text, "BUG-0001").map((row) => row.split(" | ").slice(0, 3)), [
            ["| [BUG-0001](chat/BUG-0001-one.md)", "One", "chat"],
            [`| [BUG-0001](${file})`, "Other", "polar"]
        ]);
    }
});

test("a second report under a taken number is warned about, and the others are still indexed", () => {
    const files = [titled("calls/BUG-0001-again.md", "Again"), titled("chat/BUG-0001-one.md", "One"), three, titled("chat/BUG-0004-four.md", "Four")];
    const { text, added, warnings } = indexLedger(readme, collectReports(files));
    assert.deepEqual(added, ["BUG-0004"]);
    assert.equal(rowsOf(text, "BUG-0001").length, 1);
    assert.deepEqual(warnings, ["BUG-0001 is already used by chat/BUG-0001-one.md: give calls/BUG-0001-again.md the next free number to get a row"]);
});

test("a duplicate is settled by renumbering either report", () => {
    const again = titled("chat/BUG-0001-again.md", "Again");
    const one = titled("chat/BUG-0001-one.md", "One");
    for (const files of [[one, titled("chat/BUG-0004-again.md", "Again")], [again, titled("chat/BUG-0004-one.md", "One")]]) {
        const { text, added, warnings } = indexLedger(readme, collectReports([...files, three]));
        assert.deepEqual([added, warnings], [["BUG-0004"], []]);
        for (const [file, source] of files) {
            const [id, title] = source.trim().slice(2).split(": ");
            assert.deepEqual(rowsOf(text, id).map((row) => row.split(" | ").slice(0, 2)), [[`| [${id}](${file})`, title]]);
        }
    }
});

test("a row whose report is gone is kept and warned about", () => {
    const { text, warnings } = indexLedger(readme, collectReports([three]));
    assert.equal(rowsOf(text, "BUG-0001").length, 1);
    assert.deepEqual(warnings, ["the row of BUG-0001 links to chat/BUG-0001-one.md, which is not a report"]);
});
