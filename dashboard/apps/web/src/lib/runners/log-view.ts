/**
 * A job's log as rows: the time each line carries, the runner's `##[...]`
 * markers turned into groups and levels, and which rows a screen draws.
 */

export type LineKind = "line" | "group" | "command" | "error" | "warning";

export interface LogRow {
    /** Its number in the log, from 1. */
    n: number;
    time: string | null;
    text: string;
    kind: LineKind;
    /** What a group header is collapsed by; it survives the log growing. */
    key: string | null;
    /** The key of the group this row is inside. */
    group: string | null;
}

const TIME = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) ?/;
const MARKER = /^(?:##\[(group|endgroup|error|warning)\]|\[(command)\])/;

export function parseLog(log: string): LogRow[] {
    const lines = log.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    const rows: LogRow[] = [];
    let group: string | null = null;
    lines.forEach((line, index) => {
        const stamp = TIME.exec(line);
        const rest = stamp ? line.slice(stamp[0].length) : line;
        const marker = MARKER.exec(rest);
        const name = marker?.[1] ?? marker?.[2];
        if (name === "endgroup") {
            group = null;
            return;
        }
        const row: LogRow = {
            n: index + 1,
            time: stamp?.[1] ?? null,
            text: marker ? rest.slice(marker[0].length) : rest,
            kind: (name as LineKind | undefined) ?? "line",
            key: null,
            group
        };
        if (name === "group") {
            row.key = `${row.time ?? row.n} ${row.text}`;
            row.group = null;
            group = row.key;
        }
        rows.push(row);
    });
    return rows;
}

/** A search shows every match, folded or not; otherwise folded groups are left out. */
export function visibleRows(rows: readonly LogRow[], folded: ReadonlySet<string>, query: string): LogRow[] {
    const needle = query.trim().toLowerCase();
    if (needle) return rows.filter((row) => row.text.toLowerCase().includes(needle));
    return rows.filter((row) => row.group === null || !folded.has(row.group));
}

/** The end of `text`, at most `max` characters, starting on a whole line. */
export function keepTail(text: string, max: number): string {
    if (text.length <= max) return text;
    const from = text.indexOf("\n", text.length - max - 1);
    return from < 0 ? text.slice(-max) : text.slice(from + 1);
}
