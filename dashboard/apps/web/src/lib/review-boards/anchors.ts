/**
 * Where a board points into code: `head/path#L10-L24`, `base/path#L7`, or
 * `diff/path#L84-R90` for a range that starts on one side and ends on the other.
 *
 * The same spelling Whiteboard (devdotfast/whiteboard, MIT) uses; see
 * THIRD_PARTY_NOTICES.md in this folder.
 */

export type Side = "base" | "head";

export interface SourceSelection {
    readonly file: string;
    readonly start: { readonly side: Side; readonly line: number };
    readonly end: { readonly side: Side; readonly line: number };
}

const SAME_SIDE = /^(base|head)\/([^#]+)#L(\d+)(?:-L(\d+))?$/;
const CROSS_SIDE = /^diff\/([^#]+)#([LR])(\d+)-([LR])(\d+)$/;

export const ANCHOR_FORMS = "head/path#L10-L24, base/path#L7 or diff/path#L84-R90";

/** A repository-relative path: no leading slash, drive letter or step upwards. */
export function isRepoPath(path: string): boolean {
    if (!path || path.length > 1024 || path.startsWith("/") || /^[A-Za-z]:/.test(path)) return false;
    if (path.includes("\\") || /[\u0000-\u001f]/.test(path)) return false;
    return path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

export function parseAnchor(text: string): SourceSelection | null {
    const same = SAME_SIDE.exec(text);
    if (same) {
        const side = same[1] as Side;
        const start = Number(same[3]);
        const end = Number(same[4] ?? same[3]);
        if (!isRepoPath(same[2]!) || start < 1 || end < start) return null;
        return { file: same[2]!, start: { side, line: start }, end: { side, line: end } };
    }
    const cross = CROSS_SIDE.exec(text);
    if (!cross || cross[2] === cross[4] || !isRepoPath(cross[1]!)) return null;
    const side = (letter: string): Side => (letter === "L" ? "base" : "head");
    const start = Number(cross[3]);
    const end = Number(cross[5]);
    if (start < 1 || end < 1) return null;
    return {
        file: cross[1]!,
        start: { side: side(cross[2]!), line: start },
        end: { side: side(cross[4]!), line: end }
    };
}
