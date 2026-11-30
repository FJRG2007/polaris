/**
 * Where the live plan draws each table and what its label says, so no two
 * tables (with their chairs) ever meet and no label runs past its table, on
 * any screen, at any zoom, whatever positions were saved. Pure, in grid units.
 */

import { PLAN_MIN, chairsOf, planScale, snap, type TableBox } from "./floor";

/** How far a chair circle reaches past its center (radius plus half its stroke). */
const CHAIR_REACH = 0.31;
/** How far the selection ring reaches past the table edge. */
const RING_REACH = 0.23;
/** Empty space kept between two tables' footprints, in grid units. */
export const FOOTPRINT_GAP = 0.25;

export interface Rect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/**
 * Everything a table draws: the table, its chairs and the selection ring. The
 * label is fitted inside the table (fitLabel), so it never adds to this. Two
 * tables are apart when their footprints are, not when their tops are.
 */
export function footprint(table: TableBox): Rect {
    let minX = table.x - RING_REACH;
    let minY = table.y - RING_REACH;
    let maxX = table.x + table.width + RING_REACH;
    let maxY = table.y + table.height + RING_REACH;
    for (const c of chairsOf(table)) {
        minX = Math.min(minX, c.cx - CHAIR_REACH);
        minY = Math.min(minY, c.cy - CHAIR_REACH);
        maxX = Math.max(maxX, c.cx + CHAIR_REACH);
        maxY = Math.max(maxY, c.cy + CHAIR_REACH);
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Whether two rectangles come closer than `gap` (touching at exactly `gap` is apart). */
export function intersects(a: Rect, b: Rect, gap = 0): boolean {
    const e = 1e-9;
    return a.x < b.x + b.width + gap - e && b.x < a.x + a.width + gap - e && a.y < b.y + b.height + gap - e && b.y < a.y + a.height + gap - e;
}

/** The pairs of tables (by index) whose footprints overlap or come closer than `gap`. */
export function collisions(tables: readonly TableBox[], gap = 0): Array<[number, number]> {
    const boxes = tables.map(footprint);
    const out: Array<[number, number]> = [];
    for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) if (intersects(boxes[i]!, boxes[j]!, gap)) out.push([i, j]);
    }
    return out;
}

function unionOf(boxes: readonly Rect[]): Rect {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const b of boxes) {
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.width);
        maxY = Math.max(maxY, b.y + b.height);
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Past this much spreading the saved plan is too crowded to keep its shape: tables go on a grid. */
const MAX_SPREAD = 3;
/** How far a plan is stretched along one side to fill a wide (or tall) screen. */
const MAX_STRETCH = 1.6;

/**
 * Where the live plan draws each table so no two footprints meet. Positions
 * spread apart from each other just enough - every table keeps its size and
 * its place relative to the others - and, given the screen's aspect, stretch
 * along the side the screen has room for. A plan that would need more than a
 * threefold spread (tables stacked on each other) goes on a grid in reading
 * order instead. Deterministic: the same tables always draw the same way.
 */
export function spreadTables<T extends TableBox>(tables: readonly T[], aspect?: number): T[] {
    if (tables.length < 2) return tables.slice();
    const boxes = tables.map(footprint);
    const centers = tables.map((t) => ({ x: t.x + t.width / 2, y: t.y + t.height / 2 }));
    // How far each footprint reaches from its table's center, per side.
    const reach = boxes.map((b, i) => ({ l: centers[i]!.x - b.x, r: b.x + b.width - centers[i]!.x, t: centers[i]!.y - b.y, b: b.y + b.height - centers[i]!.y }));
    let spread = 1;
    for (let i = 0; i < tables.length && spread <= MAX_SPREAD; i++) {
        for (let j = i + 1; j < tables.length; j++) {
            if (!intersects(boxes[i]!, boxes[j]!, FOOTPRINT_GAP)) continue;
            const dx = centers[j]!.x - centers[i]!.x;
            const dy = centers[j]!.y - centers[i]!.y;
            const needX = dx > 0 ? (reach[i]!.r + reach[j]!.l + FOOTPRINT_GAP) / dx : dx < 0 ? (reach[i]!.l + reach[j]!.r + FOOTPRINT_GAP) / -dx : Infinity;
            const needY = dy > 0 ? (reach[i]!.b + reach[j]!.t + FOOTPRINT_GAP) / dy : dy < 0 ? (reach[i]!.t + reach[j]!.b + FOOTPRINT_GAP) / -dy : Infinity;
            spread = Math.max(spread, Math.min(needX, needY));
        }
    }
    const placed = spread <= MAX_SPREAD
        ? tables.map((t, i) => ({ ...t, x: centers[i]!.x * spread - t.width / 2, y: centers[i]!.y * spread - t.height / 2 }))
        : onGrid(tables, boxes, aspect);
    return aspect && aspect > 0 ? stretch(placed, aspect) : placed;
}

/** Tables in reading order (top to bottom, left to right), each centered in a cell the largest footprint fits. */
function onGrid<T extends TableBox>(tables: readonly T[], boxes: readonly Rect[], aspect = 1.5): T[] {
    const order = tables.map((_, i) => i).sort((a, b) => tables[a]!.y - tables[b]!.y || tables[a]!.x - tables[b]!.x || a - b);
    const cellW = Math.max(...boxes.map((b) => b.width)) + FOOTPRINT_GAP;
    const cellH = Math.max(...boxes.map((b) => b.height)) + FOOTPRINT_GAP;
    const cols = Math.max(1, Math.min(tables.length, Math.round(Math.sqrt((tables.length * aspect * cellH) / cellW))));
    const out = tables.slice();
    order.forEach((index, n) => {
        const t = tables[index]!;
        const box = boxes[index]!;
        const cx = (n % cols) * cellW + cellW / 2;
        const cy = Math.floor(n / cols) * cellH + cellH / 2;
        out[index] = { ...t, x: cx - box.width / 2 + (t.x - box.x), y: cy - box.height / 2 + (t.y - box.y) };
    });
    return out;
}

/** Centers spread further along one axis so the plan's shape nears the screen's. Only ever moves tables apart. */
function stretch<T extends TableBox>(tables: readonly T[], aspect: number): T[] {
    const box = unionOf(tables.map(footprint));
    const ratio = box.width / box.height;
    const wide = ratio < aspect;
    const k = Math.min(MAX_STRETCH, wide ? aspect / ratio : ratio / aspect);
    if (k <= 1.01) return tables.slice();
    return tables.map((t) => {
        const cx = t.x + t.width / 2;
        const cy = t.y + t.height / 2;
        return wide ? { ...t, x: box.x + (cx - box.x) * k - t.width / 2 } : { ...t, y: box.y + (cy - box.y) * k - t.height / 2 };
    });
}

/**
 * The live plan as drawn: tables spread apart, the box around every footprint
 * with a margin (never smaller than PLAN_MIN), and pixels per grid unit - the
 * box fitted to the space, but never so small that a table falls under 48 px
 * (the plan scrolls instead). Zoom scales sizes and positions together, so it
 * never makes two tables meet.
 */
export function planLayout<T extends TableBox>(
    tables: readonly T[],
    space: { readonly width: number; readonly height: number } | null,
    zoom = 1,
    margin = 0.5
): { tables: T[]; box: Rect; scale: number | null } {
    const sized = space && space.width > 0 && space.height > 0 ? space : null;
    const placed = spreadTables(tables, sized ? sized.width / sized.height : undefined);
    let box: Rect = { x: 0, y: 0, width: PLAN_MIN.width, height: PLAN_MIN.height };
    if (placed.length > 0) {
        const fit = unionOf(placed.map(footprint));
        const width = Math.max(fit.width + margin * 2, PLAN_MIN.width);
        const height = Math.max(fit.height + margin * 2, PLAN_MIN.height);
        box = { x: fit.x - (width - fit.width) / 2, y: fit.y - (height - fit.height) / 2, width, height };
    }
    return { tables: placed, box, scale: sized ? planScale(box, placed, sized, zoom) : null };
}

/** Width of one character as a share of the font size: generous, so an estimate never runs past the table. */
const CHAR_EM = 0.62;
const BOLD_EM = 0.68;
/** Line height and baseline position as shares of the font size. */
const LINE_EM = 1.2;
const BASELINE_EM = 0.92;
/** Space kept between a label and the table's edge. */
const LABEL_PAD = 0.12;

export interface LabelRow {
    readonly key: string;
    readonly text: string;
    /** A shorter text for when `text` does not fit whole (the minutes without the waiter). */
    readonly short?: string;
    readonly size: number;
    /** The smallest size the row may shrink to before it is cut (an amount is never cut). */
    readonly minSize?: number;
    readonly bold?: boolean;
    /** Room before the text for an icon, as a share of the size (0: none). */
    readonly icon?: number;
}

export interface FittedRow {
    readonly key: string;
    readonly text: string;
    readonly size: number;
    readonly bold: boolean;
    /** The baseline. */
    readonly y: number;
    /** Left edge of the icon + text run, which is centered on the table. */
    readonly left: number;
    readonly width: number;
    readonly iconSize: number;
}

/** Narrow characters (digits, separators) as a share of the font size; anything else is CHAR_EM. */
function charEm(c: string): number {
    if (/[0-9]/.test(c)) return 0.58;
    if (/[.,:;' ]/.test(c)) return 0.32;
    if (/[-()]/.test(c)) return 0.4;
    return CHAR_EM;
}

/** A label's estimated width, in grid units: generous per character, so it never runs past the table. */
export function textWidth(text: string, size: number, bold = false): number {
    let em = 0;
    for (const c of text) em += charEm(c);
    return em * size * (bold ? BOLD_EM / CHAR_EM : 1);
}

/** Width free on a horizontal band of a table: a square's whole width, a round one's chord. */
function bandWidth(table: TableBox, top: number, bottom: number): number {
    if (table.shape !== "round") return table.width - LABEL_PAD * 2;
    const cy = table.y + table.height / 2;
    const ry = table.height / 2;
    const dy = Math.max(Math.abs(top - cy), Math.abs(bottom - cy));
    if (dy >= ry) return 0;
    return table.width * Math.sqrt(1 - (dy / ry) ** 2) - LABEL_PAD * 2;
}

/** A text cut to `max` characters, the last three of them "...". */
export function clip(text: string, max: number): string {
    if (text.length <= max) return text;
    return max <= 3 ? text.slice(0, Math.max(1, max)) : `${text.slice(0, max - 3)}...`;
}

/**
 * The rows of a table's label that fit inside it, most important first: rows
 * from the end are dropped until the rest stack inside the table's height and
 * each has room for a couple of characters; a row too long is shortened (its
 * `short` text, else cut with "..."). The whole text stays in the table's
 * title, so nothing becomes unreachable.
 */
export function fitLabel(table: TableBox, rows: readonly LabelRow[]): FittedRow[] {
    for (let count = rows.length; count > 0; count--) {
        const chosen = rows.slice(0, count);
        const height = chosen.reduce((s, r) => s + r.size * LINE_EM, 0);
        if (height > table.height - LABEL_PAD * 2) continue;
        let top = table.y + (table.height - height) / 2;
        const out: FittedRow[] = [];
        let ok = true;
        for (const asked of chosen) {
            const bottom = top + asked.size * LINE_EM;
            const free = bandWidth(table, top, bottom);
            // Too long at its size: shrink it (down to its least size) before shortening it.
            const whole = textWidth(asked.text, asked.size, asked.bold) + (asked.icon ? asked.size * (asked.icon + 0.15) : 0);
            const size = asked.minSize !== undefined && whole > free ? Math.max(asked.minSize, (asked.size * free) / whole) : asked.size;
            const row = { ...asked, size };
            const iconSize = row.icon ? row.size * row.icon : 0;
            const iconRun = iconSize > 0 ? iconSize + row.size * 0.15 : 0;
            const room = free - iconRun;
            const bold = Boolean(row.bold);
            const perChar = row.size * (bold ? BOLD_EM : CHAR_EM);
            if (row.minSize !== undefined && textWidth(row.text, row.size, bold) > room && (row.short === undefined || textWidth(row.short, row.size, bold) > room)) {
                ok = false;
                break;
            }
            if (room < perChar * Math.min(2, Math.max(1, row.text.length))) {
                ok = false;
                break;
            }
            const text = textWidth(row.text, row.size, bold) <= room
                ? row.text
                : row.short !== undefined && textWidth(row.short, row.size, bold) <= room
                  ? row.short
                  : clip(row.text, Math.max(1, Math.floor(room / perChar)));
            const width = iconRun + textWidth(text, row.size, bold);
            // Centered in the band the row was given at its asked size.
            const baseline = top + (asked.size * LINE_EM - size * LINE_EM) / 2 + size * BASELINE_EM;
            out.push({ key: row.key, text, size, bold, y: baseline, left: table.x + table.width / 2 - width / 2, width, iconSize });
            top = bottom;
        }
        if (ok) return out;
    }
    return [];
}

/**
 * The nearest place in the editor where a table's footprint meets no other's:
 * where it was put when that is free, else the closest free spot on the
 * half-unit grid, searched ring by ring outwards.
 */
export function freeSpot(table: TableBox, others: readonly TableBox[], step = 0.5, rings = 120): { x: number; y: number } {
    const boxes = others.map(footprint);
    const free = (x: number, y: number) => {
        const box = footprint({ ...table, x, y });
        return !boxes.some((b) => intersects(box, b, FOOTPRINT_GAP));
    };
    if (free(table.x, table.y)) return { x: table.x, y: table.y };
    for (let ring = 1; ring <= rings; ring++) {
        let best: { x: number; y: number; d: number } | null = null;
        for (let i = -ring; i <= ring; i++) {
            for (const [dx, dy] of [[i, -ring], [i, ring], [-ring, i], [ring, i]] as const) {
                const x = snap(table.x + dx * step, step);
                const y = snap(table.y + dy * step, step);
                const d = (x - table.x) ** 2 + (y - table.y) ** 2;
                if ((!best || d < best.d) && free(x, y)) best = { x, y, d };
            }
        }
        if (best) return { x: best.x, y: best.y };
    }
    return { x: table.x, y: table.y };
}
