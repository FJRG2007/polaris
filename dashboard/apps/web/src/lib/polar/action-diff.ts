/**
 * The change an edit made, as the lines a diff draws: removed, added and the
 * context around them, numbered on both sides. Built from what the step
 * carries - the text it replaced and the text it wrote (an Edit's
 * `old_string`/`new_string`, a Write's content), or a patch it was given or
 * answered with (a unified diff, Codex's `*** Update File:` envelope).
 *
 * Computed only when a step is opened, and bounded: a comparison that would
 * cost more than `COMPARE_MOST` cells, or a diff longer than `DIFF_LINES_MOST`
 * lines, is cut rather than allowed to freeze the page. Pure and client-safe.
 */

export type DiffLineKind = "add" | "del" | "ctx" | "hunk" | "file";

export interface DiffLine {
    readonly kind: DiffLineKind;
    readonly text: string;
    /** The line's number in the old file, for a removed or a context line. */
    readonly oldNo: number | null;
    /** The line's number in the new file, for an added or a context line. */
    readonly newNo: number | null;
}

export interface Diff {
    readonly lines: readonly DiffLine[];
    readonly added: number;
    readonly removed: number;
    /** Lines left out because the diff ran past what is drawn. */
    readonly cut: number;
}

/** The most lines one diff draws; the rest are counted, not drawn. */
export const DIFF_LINES_MOST = 2_000;
/** The most cells (old lines x new lines) the line comparison may spend. */
export const COMPARE_MOST = 400_000;
/** Context lines kept around a change. */
const CONTEXT = 3;

function splitLines(text: string): string[] {
    if (text === "") return [];
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    // A file's last newline is not a line of its own.
    if (lines.at(-1) === "") lines.pop();
    return lines;
}

export type Op = { readonly kind: "add" | "del" | "ctx"; readonly text: string };

/**
 * The line operations from `before` to `after`: the common start and end kept
 * as context, the middle compared by longest common subsequence while that is
 * affordable and replaced whole when it is not.
 */
export function lineOps(before: readonly string[], after: readonly string[]): Op[] {
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let endOld = before.length;
    let endNew = after.length;
    while (endOld > start && endNew > start && before[endOld - 1] === after[endNew - 1]) {
        endOld--;
        endNew--;
    }
    const ops: Op[] = before.slice(0, start).map((text) => ({ kind: "ctx", text }));
    const oldMid = before.slice(start, endOld);
    const newMid = after.slice(start, endNew);
    if (oldMid.length * newMid.length > COMPARE_MOST) {
        for (const text of oldMid) ops.push({ kind: "del", text });
        for (const text of newMid) ops.push({ kind: "add", text });
    } else {
        ops.push(...lcsOps(oldMid, newMid));
    }
    for (const text of before.slice(endOld)) ops.push({ kind: "ctx", text });
    return ops;
}

function lcsOps(a: readonly string[], b: readonly string[]): Op[] {
    const n = a.length;
    const m = b.length;
    if (n === 0) return b.map((text) => ({ kind: "add", text }));
    if (m === 0) return a.map((text) => ({ kind: "del", text }));
    // Lengths of the common subsequence of a[i..] and b[j..], row by row.
    const table = new Uint32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            table[i * (m + 1) + j] =
                a[i] === b[j]
                    ? table[(i + 1) * (m + 1) + j + 1]! + 1
                    : Math.max(table[(i + 1) * (m + 1) + j]!, table[i * (m + 1) + j + 1]!);
        }
    }
    const ops: Op[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (a[i] === b[j]) {
            ops.push({ kind: "ctx", text: a[i]! });
            i++;
            j++;
        } else if (table[(i + 1) * (m + 1) + j]! >= table[i * (m + 1) + j + 1]!) {
            ops.push({ kind: "del", text: a[i]! });
            i++;
        } else {
            ops.push({ kind: "add", text: b[j]! });
            j++;
        }
    }
    while (i < n) ops.push({ kind: "del", text: a[i++]! });
    while (j < m) ops.push({ kind: "add", text: b[j++]! });
    return ops;
}

/** Collects lines up to the drawing limit and counts the rest. */
class DiffBuilder {
    readonly lines: DiffLine[] = [];
    added = 0;
    removed = 0;
    cut = 0;
    push(line: DiffLine): void {
        if (line.kind === "add") this.added++;
        if (line.kind === "del") this.removed++;
        if (this.lines.length < DIFF_LINES_MOST) this.lines.push(line);
        else this.cut++;
    }
    done(): Diff {
        return { lines: this.lines, added: this.added, removed: this.removed, cut: this.cut };
    }
}

/**
 * The diff from `before` to `after`, as hunks with three lines of context, the
 * way `git diff` shows it. `firstLine` is where the replaced text starts in
 * its file, when the step said; an Edit's strings carry no position, so they
 * are numbered from 1 within the excerpt. Pure.
 */
export function diffTexts(before: string, after: string, firstLine = 1): Diff {
    const ops = lineOps(splitLines(before), splitLines(after));
    const out = new DiffBuilder();
    // Which ops are within CONTEXT of a change, and so drawn.
    const near = new Uint8Array(ops.length);
    ops.forEach((op, index) => {
        if (op.kind === "ctx") return;
        for (let k = Math.max(0, index - CONTEXT); k <= Math.min(ops.length - 1, index + CONTEXT); k++) near[k] = 1;
    });
    let oldNo = firstLine;
    let newNo = firstLine;
    let open = false;
    ops.forEach((op, index) => {
        if (near[index]) {
            if (!open) {
                out.push({ kind: "hunk", text: "", oldNo, newNo });
                open = true;
            }
            out.push({
                kind: op.kind,
                text: op.text,
                oldNo: op.kind === "add" ? null : oldNo,
                newNo: op.kind === "del" ? null : newNo
            });
        } else {
            open = false;
        }
        if (op.kind !== "add") oldNo++;
        if (op.kind !== "del") newNo++;
    });
    return out.done();
}

/** Several replacements of one file (a MultiEdit), one after the other. */
export function diffEdits(edits: readonly { readonly before: string; readonly after: string }[]): Diff {
    const out = new DiffBuilder();
    for (const edit of edits) {
        const one = diffTexts(edit.before, edit.after);
        for (const line of one.lines) out.push(line);
        out.cut += one.cut;
        // The counted-but-cut lines of each part still count as changes.
        out.added += one.added - one.lines.filter((line) => line.kind === "add").length;
        out.removed += one.removed - one.lines.filter((line) => line.kind === "del").length;
    }
    return out.done();
}

const HUNK = /^@@+ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@+(.*)$/;
const FILE_HEADER = /^(?:diff --git |--- |\+\+\+ |\*\*\* (?:Update|Add|Delete) File: |\*\*\* Move to: |index [0-9a-f]+\.\.)/;

/** Whether a text reads as a patch: a unified diff or Codex's envelope. */
export function looksLikePatch(text: string): boolean {
    const head = text.slice(0, 4_000);
    if (/^\*\*\* Begin Patch/m.test(head)) return true;
    return /^@@+ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(head) && /^[+-]/m.test(head);
}

/**
 * A patch's lines as a diff: file headers named, hunks numbered from their
 * header, `+`/`-`/` ` lines counted on their side. A patch cut short by the
 * stored length simply ends where it was cut. Pure.
 */
export function parsePatch(text: string): Diff {
    const out = new DiffBuilder();
    let oldNo = 1;
    let newNo = 1;
    for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
        if (raw === "*** Begin Patch" || raw === "*** End Patch" || raw === "\\ No newline at end of file") continue;
        const hunk = HUNK.exec(raw);
        if (hunk) {
            oldNo = Number(hunk[1]);
            newNo = Number(hunk[2]);
            out.push({ kind: "hunk", text: hunk[3]!.trim(), oldNo, newNo });
            continue;
        }
        if (FILE_HEADER.test(raw)) {
            const name = raw
                .replace(/^\*\*\* (?:Update|Add|Delete) File: |^\*\*\* Move to: /, "")
                .replace(/^diff --git a\/(\S+) b\/.*$/, "$1")
                .replace(/^(?:---|\+\+\+) (?:[ab]\/)?/, "");
            // `--- a/x` and `+++ b/x` name the same file `diff --git` did.
            const last = out.lines.at(-1);
            if (!(last?.kind === "file" && last.text === name) && !/^index /.test(raw) && name !== "/dev/null") {
                out.push({ kind: "file", text: name, oldNo: null, newNo: null });
            }
            continue;
        }
        if (raw.startsWith("@@")) {
            // Codex's envelope marks a hunk with a bare `@@` and no numbers.
            out.push({ kind: "hunk", text: raw.replace(/^@@+\s*/, ""), oldNo: null, newNo: null });
            continue;
        }
        if (raw.startsWith("+")) {
            out.push({ kind: "add", text: raw.slice(1), oldNo: null, newNo: newNo++ });
        } else if (raw.startsWith("-")) {
            out.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++, newNo: null });
        } else if (raw.startsWith(" ")) {
            out.push({ kind: "ctx", text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
        }
    }
    return out.done();
}
