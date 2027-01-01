/** What a search through a checkout found, read from `git grep -z --column`. Pure. */

import { PatternBudgetError, PatternError, SafeRegex, StepBudget } from "@/lib/polar/rules/regex";

export interface FoundLine {
    readonly line: number;
    readonly before: string;
    readonly match: string;
    readonly after: string;
}

export interface FoundFile {
    readonly path: string;
    readonly lines: readonly FoundLine[];
}

export interface SearchInput {
    readonly text: string;
    /** Files to look in and, after a "!", to leave out: "src/, *.ts, !*.test.ts". */
    readonly where: string;
    readonly matchCase: boolean;
    readonly word: boolean;
    readonly regexp: boolean;
}

/** A line of a minified file is no use past this. */
const LINE_MOST = 400;
const BEFORE_MOST = 80;
/** Work telling where the matches of one search end may take. */
const SEARCH_STEPS = 10_000_000;

/** The paths typed by hand as git reads them: a bare name anywhere, a folder
 *  with everything in it. */
export function pathspecs(where: string): string[] {
    const typed = where
        .split(",")
        .map((each) => each.trim())
        .filter(Boolean)
        .slice(0, 20);
    const specs = typed.flatMap((each) => {
        const out = each.startsWith("!");
        const path = each
            .slice(out ? 1 : 0)
            .trim()
            .replace(/^\.?\/+/, "");
        if (!path) return [];
        const folder = path.endsWith("/") || !/[*?.[]/.test(path);
        const inside = folder ? `${path.replace(/\/+$/, "")}/**` : path;
        const anywhere = path.replace(/\/+$/, "").includes("/") ? inside : `**/${inside}`;
        return [`:(glob${out ? ",exclude" : ""})${anywhere}`];
    });
    // Only things to leave out leaves out of nothing.
    return specs.length > 0 && specs.every((spec) => spec.startsWith(":(glob,exclude)"))
        ? [".", ...specs]
        : specs;
}

/** Where a match ends: git says only where it starts. A pattern written in a
 *  way only git reads, or too costly to follow, ends where it starts. */
function lengths(input: SearchInput): (rest: string) => number {
    if (!input.regexp) return () => input.text.length;
    const budget = new StepBudget(SEARCH_STEPS);
    let pattern: SafeRegex;
    try {
        pattern = new SafeRegex(input.text, { ignoreCase: !input.matchCase });
    } catch (error) {
        if (!(error instanceof PatternError)) throw error;
        return () => 0;
    }
    return (rest) => {
        try {
            return pattern.matchLength(rest.slice(0, LINE_MOST), budget);
        } catch (error) {
            if (!(error instanceof PatternBudgetError)) throw error;
            return 0;
        }
    };
}

export function parseSearch(output: Buffer, input: SearchInput): FoundFile[] {
    const files = new Map<string, FoundLine[]>();
    const lengthOf = lengths(input);
    let at = 0;
    while (at < output.length) {
        const end = output.indexOf(10, at);
        // Without its line break the last one was cut short.
        if (end === -1) break;
        const row = output.subarray(at, end);
        at = end + 1;
        const path = row.indexOf(0);
        const line = row.indexOf(0, path + 1);
        const column = row.indexOf(0, line + 1);
        if (path < 1 || line === -1 || column === -1) continue;
        const text = row.subarray(column + 1);
        // git counts bytes, and a match may start after an accent.
        const from = Math.max(0, Number(row.subarray(line + 1, column).toString()) - 1);
        const before = text.subarray(0, from).toString("utf8");
        const rest = text.subarray(from).toString("utf8").replace(/\r$/, "");
        const length = lengthOf(rest);
        const name = row.subarray(0, path).toString("utf8");
        const lines = files.get(name) ?? [];
        lines.push({
            line: Number(row.subarray(path + 1, line).toString()),
            before: before.slice(-BEFORE_MOST),
            match: rest.slice(0, Math.min(length, LINE_MOST)),
            after: rest.slice(length, LINE_MOST)
        });
        files.set(name, lines);
    }
    return [...files].map(([path, lines]) => ({ path, lines }));
}
