/** Which lines of a file its small map shows, and where the ink of each goes. Pure. */

/** The height of one line on the map. */
export const ROW = 2;
const TAB = 4;

/** The lines on screen, counted from 1. */
interface OnScreen {
    readonly from: number;
    readonly to: number;
}

const rowsOf = (height: number) => Math.max(1, Math.floor(height / ROW));

/** All of a file that fits; of a longer one, a part that moves with the
 *  scroll, so its ends are reached together with the file's. */
export function mapFrame(
    lines: number,
    seen: OnScreen,
    height: number
): { first: number; count: number } {
    const rows = rowsOf(height);
    if (lines <= rows) return { first: 1, count: lines };
    const hidden = Math.max(1, lines - (seen.to - seen.from + 1));
    const far = Math.min(1, Math.max(0, (seen.from - 1) / hidden));
    return { first: 1 + Math.round(far * (lines - rows)), count: rows };
}

/** How many lines of the file one line of the map is while it is dragged. */
export function dragPace(lines: number, seen: OnScreen, height: number): number {
    const rows = rowsOf(height);
    const shown = seen.to - seen.from + 1;
    return lines <= rows || rows <= shown ? 1 : (lines - shown) / (rows - shown);
}

/** The columns between two characters of a line that hold something, up to
 *  `width`, a tab as wide as it is in the editor. */
export function inkOf(
    text: string,
    from: number,
    to: number,
    width: number
): { from: number; to: number }[] {
    const runs: { from: number; to: number }[] = [];
    let column = 0;
    let open = -1;
    for (let at = 0; at < to && column < width; at += 1) {
        const char = text[at];
        const blank = char === " " || char === "\t";
        if (open >= 0 && blank) {
            runs.push({ from: open, to: column });
            open = -1;
        }
        if (open < 0 && !blank && at >= from) open = column;
        column += char === "\t" ? TAB - (column % TAB) : 1;
    }
    if (open >= 0) runs.push({ from: open, to: Math.min(column, width) });
    return runs;
}
