/**
 * A pull request's changes as rows with the line numbers a comment is placed
 * by, and a whole diff cut into its files. Pure: everything here came from a
 * code host and is only ever shown as text.
 */

export interface PatchRow {
    readonly kind: "hunk" | "add" | "del" | "same" | "note";
    /** The line in the file as it was, and as it is; null where it has none. */
    readonly old: number | null;
    readonly new: number | null;
    readonly text: string;
}

export interface ChangedFile {
    readonly path: string;
    /** The same as `path` unless it was moved. */
    readonly oldPath: string;
    /** Empty for a binary file, or one the host will not diff. */
    readonly patch: string;
}

/** The most of one file's patch kept. */
export const PATCH_MOST = 40_000;

export function patchRows(patch: string): PatchRow[] {
    const rows: PatchRow[] = [];
    let before = 0;
    let after = 0;
    for (const line of patch.replace(/\n$/, "").split("\n")) {
        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
        if (hunk) {
            before = Number(hunk[1]);
            after = Number(hunk[2]);
            rows.push({ kind: "hunk", old: null, new: null, text: line });
        } else if (!before && !after) continue;
        else if (line.startsWith("+"))
            rows.push({ kind: "add", old: null, new: after++, text: line });
        else if (line.startsWith("-"))
            rows.push({ kind: "del", old: before++, new: null, text: line });
        else if (line.startsWith("\\"))
            rows.push({ kind: "note", old: null, new: null, text: line });
        else rows.push({ kind: "same", old: before++, new: after++, text: line });
    }
    return rows;
}

/** One diff of many files, as the API of some hosts gives it, file by file. */
export function splitDiff(diff: string): ChangedFile[] {
    return diff
        .split(/^diff --git /m)
        .slice(1)
        .map((part) => {
            const at = part.indexOf("\n@@ ");
            const head = at < 0 ? part : part.slice(0, at);
            const named = /^a\/(.*?) b\/(.*)$/m.exec(head.split("\n")[0] ?? "");
            const moved = /^rename from (.*)$/m.exec(head)?.[1];
            const path = /^rename to (.*)$/m.exec(head)?.[1] ?? named?.[2] ?? "";
            return {
                path,
                oldPath: moved ?? named?.[1] ?? path,
                patch: at < 0 ? "" : part.slice(at + 1, at + 1 + PATCH_MOST)
            };
        })
        .filter((file) => file.path);
}
