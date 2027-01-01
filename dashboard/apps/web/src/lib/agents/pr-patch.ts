/** A file's patch as rows a line comment can be put on. Pure. */

export interface PatchRow {
    readonly kind: "hunk" | "add" | "del" | "same";
    readonly text: string;
    /** The line a comment names, on the side it names; null on a hunk header. */
    readonly line: number | null;
    readonly side: "LEFT" | "RIGHT";
}

export function patchRows(patch: string): PatchRow[] {
    const rows: PatchRow[] = [];
    let before = 0;
    let after = 0;
    for (const text of patch.split("\n")) {
        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text);
        if (hunk) {
            before = Number(hunk[1]);
            after = Number(hunk[2]);
            rows.push({ kind: "hunk", text, line: null, side: "RIGHT" });
        } else if (text.startsWith("+"))
            rows.push({ kind: "add", text, line: after++, side: "RIGHT" });
        else if (text.startsWith("-"))
            rows.push({ kind: "del", text, line: before++, side: "LEFT" });
        else if (text.startsWith(" ")) {
            rows.push({ kind: "same", text, line: after++, side: "RIGHT" });
            before++;
        }
    }
    return rows;
}
