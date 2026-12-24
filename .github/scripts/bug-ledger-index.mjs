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
// Reports live in a category folder (docs/bugs/<category>/BUG-NNNN-<slug>.md).
// One still at the top level is indexed too, under the category "unsorted". The
// category is the folder, so the row is never wrong about it. A report whose
// number already has a row gets none, and a warning names both files: the run
// still succeeds, because a failed check on main reads as a broken build.
//
// Rows already in the table keep their words, so a status somebody edited by
// hand stays as written; only the link and category follow a report that was
// moved or renamed. A field the header lacks is shown as "-". The guide to
// filing a report, between its two markers, is rewritten on every run.

import * as fs from "node:fs";
import * as url from "node:url";
import * as path from "node:path";
import * as process from "node:process";

const ROW = /^\| \[?(BUG-\d+)\b/;
const GUIDE_START = "<!-- bug-ledger:guide -->";
const GUIDE_END = "<!-- /bug-ledger:guide -->";
const UNSORTED = "unsorted";

/** The cell text for a header value: one line, no pipe to break the table. */
function cell(value) {
    const text = (value ?? "").replace(/\s+/g, " ").trim();
    return text ? text.replace(/\|/g, "\\|") : "-";
}

/**
 * The index row of one report, from its id, its Markdown source and its path
 * under docs/bugs (`calls/BUG-0002-a-slug.md`).
 */
export function reportRow(id, source, file) {
    const field = (...names) => {
        for (const name of names) {
            const value = new RegExp(`^(?:- )?(?:\\*\\*)?${name}:(?:\\*\\*)?\\s*(.+)$`, "mi").exec(source)?.[1];
            if (value) return value;
        }
        return undefined;
    };
    const heading = /^# (.+)$/m.exec(source)?.[1] ?? field("title") ?? "";
    const title = heading.replace(new RegExp(`^${id}\\s*[:-]\\s*`), "");
    const reported = /\d{4}-\d{2}-\d{2}/.exec(field("Reported") ?? "")?.[0];
    const where = field("Where", "location") ?? "";
    // The quoted paths, not the names quoted beside them: `a/b.ts` (`run`).
    const paths = [...where.matchAll(/`([^`]+)`/g)].map((match) => match[1]).filter((text) => /[/.]/.test(text));
    const location = paths.length ? paths.join(", ") : where;
    const category = categoryOf(file);
    return `| [${id}](${file}) | ${cell(title)} | ${category} | ${cell(field("Area"))} | ${cell(field("Status"))} | ${cell(location)} | ${cell(reported)} |`;
}

/** The next number nobody has used, from the ids of every report. */
function nextFree(ids) {
    const highest = Math.max(0, ...[...ids].map((id) => Number(id.slice(4))));
    return `BUG-${String(highest + 1).padStart(4, "0")}`;
}

/** The "how to file a report" block, from the folders in use and the ids taken. */
export function filingGuide(folders, ids) {
    return [
        GUIDE_START,
        "To file a report, add one file and nothing else:",
        "",
        `1. Pick the folder it belongs to: ${folders.map((folder) => `\`${folder}\``).join(", ")}. A report goes where its subject is, not where it was seen; with two areas, the first is the subject.`,
        `2. Name it \`docs/bugs/<folder>/BUG-NNNN-<slug>.md\` with the next free number, which is **${nextFree(ids)}** on main. A pull request open at the same time may have taken it: look at the open ones first, and take the next if it did. A number is used once: a second report with the same one gets no row until it is renumbered.`,
        "3. Start it with the header the row is written from: `# BUG-NNNN: <title>`, then `- Area:`, `- Status:`, `- Reported:` and `- Where:` lines. A field left out is shown as `-`.",
        "",
        "The row is written once, on main. When a report's status changes, change its row by hand too.",
        "",
        "A new folder is for a subject with several reports, never for one. A report left at the top level is indexed under `unsorted` until somebody moves it with `git mv`.",
        GUIDE_END
    ].join("\n");
}

/** The folder a report's path puts it in. */
const categoryOf = (file) => (file.includes("/") ? path.posix.dirname(file) : UNSORTED);

/** The file a row links to, or undefined for a row with no link. */
const linkOf = (line) => /^\| \[BUG-\d+\]\(([^)]+)\)/.exec(line)?.[1];

/** A row with its link and category pointing at `now`, and the rest as written. */
function relink(line, now) {
    const was = linkOf(line);
    return line
        .replace(`](${was})`, () => `](${now})`)
        .replace(` | ${categoryOf(was)} | `, () => ` | ${categoryOf(now)} | `);
}

/**
 * The rows with each link following its report: to the same file name in another
 * folder, else to the one report of that number no row links to. When the row's
 * own report took another number instead, the row is written again from the one
 * that kept it. A link that cannot be settled stays as it is.
 */
function followReports(rows, reports) {
    const filesOf = (line) => reports.get(ROW.exec(line)[1]) ?? [];
    const isDead = (line) => linkOf(line) !== undefined && !filesOf(line).some(({ file }) => file === linkOf(line));
    const slugOf = (file) => path.posix.basename(file).replace(/^BUG-\d+-/, "");
    const moved = rows.map((line) => {
        if (!isDead(line)) return line;
        const same = filesOf(line).find(({ file }) => path.posix.basename(file) === path.posix.basename(linkOf(line)));
        return same ? relink(line, same.file) : line;
    });
    const linked = new Set(moved.map(linkOf));
    const slugs = new Set([...reports.values()].flat().map(({ file }) => slugOf(file)));
    return moved.map((line) => {
        if (!isDead(line)) return line;
        const id = ROW.exec(line)[1];
        const free = filesOf(line).filter(({ file }) => !linked.has(file));
        const dead = moved.filter((other) => ROW.exec(other)[1] === id && isDead(other));
        if (free.length !== 1 || dead.length !== 1) return line;
        return slugs.has(slugOf(linkOf(line))) ? reportRow(id, free[0].source, free[0].file) : relink(line, free[0].file);
    });
}

/** What somebody has to settle by hand: reports left without a row, and links to no report. */
function ledgerWarnings(rows, reports) {
    const warnings = [];
    for (const [id, found] of reports) {
        const own = rows.filter((line) => ROW.exec(line)[1] === id);
        if (found.length <= own.length) continue;
        const links = own.map(linkOf).filter(Boolean);
        const without = found.filter(({ file }) => !links.includes(file)).map(({ file }) => file);
        warnings.push(`${id} is already used by ${links.join(" and ") || "another row"}: give ${without.join(" and ")} the next free number to get a row`);
    }
    for (const line of rows) {
        const id = ROW.exec(line)[1];
        const link = linkOf(line);
        if (link && !reports.get(id)?.some(({ file }) => file === link)) warnings.push(`the row of ${id} links to ${link}, which is not a report`);
    }
    return warnings;
}

/**
 * The README with a row for every number in `reports` (id -> [{ file, source }])
 * that has none, added after the last row in id order, and the filing guide
 * brought up to date. Returns the new text, the ids added and the warnings.
 */
export function indexLedger(readme, reports, folders = []) {
    const lines = readme.split("\n");
    const first = lines.findIndex((line) => ROW.test(line));
    if (first < 0) throw new Error("the ledger's table has no row to extend");
    let last = first;
    while (last + 1 < lines.length && ROW.test(lines[last + 1])) last++;
    const rows = followReports(lines.slice(first, last + 1), reports);
    const indexed = new Set(rows.map((line) => ROW.exec(line)[1]));
    const added = [...reports.keys()].filter((id) => !indexed.has(id)).sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)));
    // After the rows already there, which stay where they are.
    const all = [...rows, ...added.map((id) => reportRow(id, reports.get(id)[0].source, reports.get(id)[0].file))];
    let text = [...lines.slice(0, first), ...all, ...lines.slice(last + 1)].join("\n");
    const start = text.indexOf(GUIDE_START);
    const end = text.indexOf(GUIDE_END);
    if (start >= 0 && end > start) {
        const taken = new Set([...reports.keys(), ...indexed]);
        text = text.slice(0, start) + filingGuide(folders, taken) + text.slice(end + GUIDE_END.length);
    }
    return { text, added, warnings: ledgerWarnings(all, reports) };
}

/**
 * The reports of each id, from (path under docs/bugs, source) pairs. A follow-up
 * such as `# BUG-0334 (continued): ...` counts only while the report it continues
 * is missing, so one that reaches main first never keeps the row from it.
 */
export function collectReports(files) {
    const reports = new Map();
    const followUps = new Map();
    for (const [file, source] of files) {
        const id = /^(BUG-\d+)-.*\.md$/.exec(path.posix.basename(file))?.[1];
        if (!id) continue;
        const into = new RegExp(`^# ${id}\\s*\\(continued\\)`, "m").test(source) ? followUps : reports;
        into.set(id, [...(into.get(id) ?? []), { file, source }]);
    }
    for (const [id, found] of followUps) if (!reports.has(id)) reports.set(id, found.slice(0, 1));
    return reports;
}

/** Every report under `dir` as a path relative to it, and the folders that hold some. */
function listReports(dir) {
    const isReport = (name) => /^BUG-\d+-.*\.md$/.test(name);
    const files = [];
    const folders = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && isReport(entry.name)) files.push(entry.name);
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const inside = fs.readdirSync(path.join(dir, entry.name)).filter(isReport);
        if (inside.length) folders.push(entry.name);
        files.push(...inside.map((name) => `${entry.name}/${name}`));
    }
    return { files: files.sort(), folders: folders.sort() };
}

function main() {
    const dir = process.argv[2] ?? "docs/bugs";
    const { files, folders } = listReports(dir);
    const reports = collectReports(files.map((file) => [file, fs.readFileSync(path.join(dir, file), "utf8")]));
    const readmePath = path.join(dir, "README.md");
    const readme = fs.readFileSync(readmePath, "utf8");
    const { text, added, warnings } = indexLedger(readme, reports, folders);
    if (text !== readme) fs.writeFileSync(readmePath, text);
    for (const warning of warnings) process.stderr.write(`::warning::${warning}\n`);
    process.stdout.write(added.join(" "));
}

if (process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url)) {
    try {
        main();
    } catch (error) {
        process.stderr.write(`bug-ledger-index: ${error.message}\n`);
        process.exit(1);
    }
}
