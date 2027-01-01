/**
 * Who last wrote each line of a file, read out of `git blame --porcelain`: a
 * header line per line of the file, the commit's own details only the first
 * time it appears, and the line itself after a tab.
 */

export interface BlamedLine {
    /** Short commit id; empty for a line that is not committed yet. */
    commit: string;
    author: string;
    /** Seconds since 1970. */
    at: number;
    summary: string;
}

const HEADER = /^([0-9a-f]{40,64}) \d+ (\d+)(?: \d+)?$/;

export function parseBlame(text: string): BlamedLine[] {
    const known = new Map<string, BlamedLine>();
    const lines: BlamedLine[] = [];
    let current: BlamedLine | null = null;
    let at = 0;
    for (const row of text.split("\n")) {
        if (row.startsWith("\t")) {
            if (current && at > 0) lines[at - 1] = current;
            continue;
        }
        const header = HEADER.exec(row);
        if (header) {
            const id = header[1]!;
            at = Number(header[2]);
            current = known.get(id) ?? {
                commit: /^0+$/.test(id) ? "" : id.slice(0, 8),
                author: "",
                at: 0,
                summary: ""
            };
            known.set(id, current);
            continue;
        }
        if (!current) continue;
        if (row.startsWith("author ")) current.author = row.slice(7, 207);
        else if (row.startsWith("author-time ")) current.at = Number(row.slice(12)) || 0;
        else if (row.startsWith("summary ")) current.summary = row.slice(8, 208);
    }
    return lines;
}
