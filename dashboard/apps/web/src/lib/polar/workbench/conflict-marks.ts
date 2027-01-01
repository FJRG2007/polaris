/**
 * Where a file holds the markers git leaves around a conflict, line by line.
 * Only whole blocks count: a row of equals signs on its own is ordinary text.
 */

export type ConflictPart = "marker" | "current" | "ancestor" | "incoming";

export interface ConflictLine {
    /** Counted from 1. */
    readonly line: number;
    readonly part: ConflictPart;
}

export interface Conflicts {
    readonly lines: readonly ConflictLine[];
    /** The line each conflict opens on, in order. */
    readonly starts: readonly number[];
}

export function conflictsIn(text: string): Conflicts {
    const lines: ConflictLine[] = [];
    const starts: number[] = [];
    let block: ConflictLine[] = [];
    let part: "current" | "ancestor" | "incoming" | null = null;
    const all = text.split("\n");
    for (let index = 0; index < all.length; index++) {
        const row = all[index]!;
        const line = index + 1;
        if (/^<{7}( |\r?$)/.test(row)) {
            block = [{ line, part: "marker" }];
            part = "current";
        } else if (part === "current" && /^\|{7}( |\r?$)/.test(row)) {
            block.push({ line, part: "marker" });
            part = "ancestor";
        } else if (part && part !== "incoming" && /^={7}\r?$/.test(row)) {
            block.push({ line, part: "marker" });
            part = "incoming";
        } else if (part === "incoming" && /^>{7}( |\r?$)/.test(row)) {
            starts.push(block[0]!.line);
            lines.push(...block, { line, part: "marker" });
            part = null;
        } else if (part) block.push({ line, part });
    }
    return { lines, starts };
}

/** The conflict to go to from `line`, going `way`, wrapping at the ends. */
export function nextConflict(starts: readonly number[], line: number, way: 1 | -1): number | null {
    if (starts.length === 0) return null;
    const after =
        way === 1
            ? starts.find((start) => start > line)
            : [...starts].reverse().find((start) => start < line);
    return after ?? (way === 1 ? starts[0]! : starts.at(-1)!);
}
