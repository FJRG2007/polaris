/**
 * The geometry of a minefield, square or hexagonal, what its numbers prove, and
 * the dealing of one: the first cell dug and everything around it is clear, and
 * a no-guess field can be cleared from there by logic alone.
 */

import { pickOne, shuffled, type Random } from "../puzzle/seeded";

export interface Field {
    readonly width: number;
    readonly height: number;
    /** Six neighbors, odd rows set half a cell to the right. */
    readonly hex: boolean;
}

const SQUARE = [
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 0],
    [1, 0],
    [-1, 1],
    [0, 1],
    [1, 1]
] as const;
const EVEN_ROW = [
    [-1, 0],
    [1, 0],
    [-1, -1],
    [0, -1],
    [-1, 1],
    [0, 1]
] as const;
const ODD_ROW = [
    [-1, 0],
    [1, 0],
    [0, -1],
    [1, -1],
    [0, 1],
    [1, 1]
] as const;

const cache = new Map<string, readonly (readonly number[])[]>();

/** The neighbors of every cell, row by row. */
export function neighbors({ width, height, hex }: Field): readonly (readonly number[])[] {
    const key = `${width}x${height}${hex ? "h" : ""}`;
    let table = cache.get(key);
    if (!table) {
        table = Array.from({ length: width * height }, (_, cell) => {
            const x = cell % width;
            const y = Math.floor(cell / width);
            const steps = hex ? (y % 2 ? ODD_ROW : EVEN_ROW) : SQUARE;
            return steps.flatMap(([dx, dy]) =>
                x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height
                    ? [(y + dy) * width + x + dx]
                    : []
            );
        });
        cache.set(key, table);
    }
    return table;
}

export const countAt = (field: Field, mine: readonly boolean[], cell: number): number =>
    neighbors(field)[cell]!.reduce((sum, each) => sum + (mine[each] ? 1 : 0), 0);

/** Opens `cell` and, from any cell that touches no mine, all around it. Returns
 *  what it added to `open`; a `shut` cell is left alone unless it was dug. */
export function flood(
    field: Field,
    mine: readonly boolean[],
    open: boolean[],
    cell: number,
    shut: (cell: number) => boolean = () => false
): number[] {
    const added: number[] = [];
    const queue = [cell];
    while (queue.length) {
        const at = queue.pop()!;
        if (open[at] || mine[at] || (at !== cell && shut(at))) continue;
        open[at] = true;
        added.push(at);
        if (countAt(field, mine, at) === 0) queue.push(...neighbors(field)[at]!);
    }
    return added;
}

export interface Deduction {
    readonly safe: ReadonlySet<number>;
    readonly mines: ReadonlySet<number>;
}

interface Constraint {
    readonly cells: readonly number[];
    readonly need: number;
}

/**
 * What the open numbers prove, one step of it. `numbers` holds each open cell's
 * count and -1 for a shut one; `known` the mines already proven. Uses a single
 * number, then two numbers that share cells, then the total left in the field.
 */
export function deduce(
    field: Field,
    numbers: readonly number[],
    known: ReadonlySet<number>,
    total: number
): Deduction {
    const around = neighbors(field);
    const safe = new Set<number>();
    const mines = new Set<number>();
    const constraints: Constraint[] = [];
    const touching = new Map<number, number[]>();
    const settle = (cells: readonly number[], need: number) => {
        if (need === 0) for (const cell of cells) safe.add(cell);
        else if (need === cells.length) for (const cell of cells) mines.add(cell);
    };
    for (const [cell, count] of numbers.entries()) {
        if (count < 0) continue;
        const cells: number[] = [];
        let need = count;
        for (const each of around[cell]!) {
            if (known.has(each)) need -= 1;
            else if (numbers[each]! < 0) cells.push(each);
        }
        if (!cells.length) continue;
        settle(cells, need);
        for (const each of cells) {
            const list = touching.get(each);
            if (list) list.push(constraints.length);
            else touching.set(each, [constraints.length]);
        }
        constraints.push({ cells, need });
    }
    if (safe.size || mines.size) return { safe, mines };
    for (const [index, one] of constraints.entries()) {
        const others = new Set(one.cells.flatMap((cell) => touching.get(cell)!));
        const own = new Set(one.cells);
        for (const at of others) {
            if (at === index) continue;
            const two = constraints[at]!;
            const theirs = new Set(two.cells);
            const onlyTwo = two.cells.filter((cell) => !own.has(cell));
            // Two needs this many more than one, and has room only in its own cells
            if (two.need - one.need !== onlyTwo.length) continue;
            for (const cell of onlyTwo) mines.add(cell);
            for (const cell of one.cells) if (!theirs.has(cell)) safe.add(cell);
        }
    }
    if (safe.size || mines.size) return { safe, mines };
    const unknown = numbers.flatMap((count, cell) => (count < 0 && !known.has(cell) ? [cell] : []));
    settle(unknown, total - known.size);
    return { safe, mines };
}

export interface Solve {
    readonly solved: boolean;
    readonly numbers: readonly number[];
    readonly known: ReadonlySet<number>;
}

/** Plays a field from `start` by logic alone, as far as it goes. */
export function solve(field: Field, mine: readonly boolean[], start: number): Solve {
    const open: boolean[] = mine.map(() => false);
    const numbers: number[] = mine.map(() => -1);
    const known = new Set<number>();
    const total = mine.filter(Boolean).length;
    let left = mine.length - total;
    const dig = (cell: number) => {
        for (const each of flood(field, mine, open, cell)) {
            numbers[each] = countAt(field, mine, each);
            left -= 1;
        }
    };
    dig(start);
    while (left > 0) {
        const step = deduce(field, numbers, known, total);
        if (!step.safe.size && !step.mines.size) break;
        for (const cell of step.mines) known.add(cell);
        for (const cell of step.safe) dig(cell);
    }
    return { solved: left === 0, numbers, known };
}

/** Bounds on a no-guess deal, so a dense field never holds the server. */
const DEALS = 10;
const REPAIRS = 100;

export interface Deal {
    readonly mine: readonly boolean[];
    /** Whether it was proven clearable without a guess. */
    readonly solvable: boolean;
}

/** Moves one mine at the edge of what logic reached, which usually unsticks it. */
function repair(
    field: Field,
    mine: boolean[],
    stuck: Solve,
    clear: ReadonlySet<number>,
    random: Random
): boolean {
    const around = neighbors(field);
    const unknown = mine.flatMap((_, cell) =>
        stuck.numbers[cell]! < 0 && !clear.has(cell) ? [cell] : []
    );
    const edge: number[] = [];
    const inland: number[] = [];
    for (const cell of unknown) {
        if (stuck.known.has(cell)) continue;
        if (around[cell]!.some((each) => stuck.numbers[each]! >= 0)) edge.push(cell);
        else inland.push(cell);
    }
    let from = edge.filter((cell) => mine[cell]);
    let to = inland.filter((cell) => !mine[cell]);
    // Nowhere inland: move within all that is still unknown, proven mines too
    if (!from.length || !to.length) {
        from = unknown.filter((cell) => mine[cell]);
        to = unknown.filter((cell) => !mine[cell]);
    }
    if (!from.length || !to.length) return false;
    mine[pickOne(from, random)] = false;
    mine[pickOne(to, random)] = true;
    return true;
}

/** The mines of a new field, `start` and its neighbors left clear. */
export function deal(
    field: Field,
    mines: number,
    start: number,
    noGuess: boolean,
    random: Random
): Deal {
    const size = field.width * field.height;
    const clear = new Set([start, ...neighbors(field)[start]!]);
    const room = Array.from({ length: size }, (_, cell) => cell).filter((cell) => !clear.has(cell));
    const scatter = () => {
        const mine = new Array<boolean>(size).fill(false);
        for (const cell of shuffled(room, random).slice(0, mines)) mine[cell] = true;
        return mine;
    };
    let mine = scatter();
    if (!noGuess) return { mine, solvable: solve(field, mine, start).solved };
    for (let attempt = 0; attempt < DEALS; attempt++) {
        if (attempt) mine = scatter();
        for (let step = 0; step < REPAIRS; step++) {
            const tried = solve(field, mine, start);
            if (tried.solved) return { mine, solvable: true };
            if (!repair(field, mine, tried, clear, random)) break;
        }
    }
    return { mine, solvable: false };
}
