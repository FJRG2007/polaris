#!/usr/bin/env node
// Add every bug report that has no row yet to the ledger's index table.
//
//   node .github/scripts/bug-ledger-index.mjs [docs/bugs]   # prints the ids it added
//
// A report used to add its own row at the end of docs/bugs/README.md, so every
// two pull requests that each filed one conflicted on that last line, and each
// conflict was resolved by merging main into the branch, which ran its whole CI
// again (BUG-0340). A pull request now adds only its BUG-*.md file, and this
// runs on main (bug-ledger-index.yml) to write the row from the report's header:
//
//   # BUG-0001: What happened, in a line
//   - Area: Chat
//   - Status: Fixed
//   - Reported: 2026-12-07, by the owner
//   - Where: `path/one.ts`, `path/two.ts` (what in them)
//
// Rows already in the table are never rewritten, so a status somebody edited by
// hand stays as written. A field the header lacks is shown as "-".

import * as fs from "node:fs";
import * as url from "node:url";
import * as path from "node:path";
import * as process from "node:process";

const ROW = /^\| (BUG-\d+) \|/;

/** The cell text for a header value: one line, no pipe to break the table. */
function cell(value) {
    const text = (value ?? "").replace(/\s+/g, " ").trim();
    return text ? text.replace(/\|/g, "\\|") : "-";
}

/** The index row of one report, from its id and its Markdown source. */
export function reportRow(id, source) {
    const field = (name) => new RegExp(`^- ${name}:\\s*(.+)$`, "m").exec(source)?.[1];
    const heading = /^# (.+)$/m.exec(source)?.[1] ?? "";
    const title = heading.replace(new RegExp(`^${id}\\s*[:-]\\s*`), "");
    const reported = /\d{4}-\d{2}-\d{2}/.exec(field("Reported") ?? "")?.[0];
    const where = field("Where") ?? "";
    // The quoted paths, not the names quoted beside them: `a/b.ts` (`run`).
    const paths = [...where.matchAll(/`([^`]+)`/g)].map((match) => match[1]).filter((text) => /[/.]/.test(text));
    const location = paths.length ? paths.join(", ") : where;
    return `| ${id} | ${cell(title)} | ${cell(field("Area"))} | ${cell(field("Status"))} | ${cell(location)} | ${cell(reported)} |`;
}

/**
 * The README with a row for every report in `reports` (id -> source) that has
 * none, added after the last row in id order. Returns the new text and the ids
 * added.
 */
export function indexLedger(readme, reports) {
    const lines = readme.split("\n");
    const first = lines.findIndex((line) => ROW.test(line));
    if (first < 0) throw new Error("the ledger's table has no row to extend");
    let last = first;
    while (last + 1 < lines.length && ROW.test(lines[last + 1])) last++;
    const rows = lines.slice(first, last + 1);
    const indexed = new Set(rows.map((line) => ROW.exec(line)[1]));
    const added = [...reports.keys()].filter((id) => !indexed.has(id)).sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
    if (!added.length) return { text: readme, added };
    // After the rows already there, which stay where they are.
    const all = [...rows, ...added.map((id) => reportRow(id, reports.get(id)))];
    return { text: [...lines.slice(0, first), ...all, ...lines.slice(last + 1)].join("\n"), added };
}

/**
 * One report per id from (file name, source) pairs. An id can have more than one
 * file - a follow-up such as `# BUG-0334 (continued): ...` - and the row comes
 * from the report itself, the file whose heading is `# BUG-0334: ...`, so a
 * follow-up that reaches main first never writes the row in its place.
 */
export function collectReports(files) {
    const reports = new Map();
    const primary = new Set();
    for (const [name, source] of files) {
        const id = /^(BUG-\d+)-.*\.md$/.exec(name)?.[1];
        if (!id) continue;
        const isPrimary = new RegExp(`^# ${id}\\s*[:-]`, "m").test(source);
        if (reports.has(id) && (primary.has(id) || !isPrimary)) continue;
        reports.set(id, source);
        if (isPrimary) primary.add(id);
    }
    return reports;
}

function main() {
    const dir = process.argv[2] ?? "docs/bugs";
    const files = fs.readdirSync(dir).filter((name) => /^BUG-\d+-.*\.md$/.test(name)).sort();
    const reports = collectReports(files.map((name) => [name, fs.readFileSync(path.join(dir, name), "utf8")]));
    const readmePath = path.join(dir, "README.md");
    const { text, added } = indexLedger(fs.readFileSync(readmePath, "utf8"), reports);
    if (added.length) fs.writeFileSync(readmePath, text);
    process.stdout.write(added.join(" "));
}

if (process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url)) main();
