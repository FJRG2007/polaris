/**
 * Sudoku boards: a full grid dealt from a seed, dug down to a puzzle with one
 * solution, and graded by the hardest technique a person needs to finish it.
 * Cells are 0-80, row by row; 0 is an empty cell.
 */

import { seeded, shuffled, type Random } from "../puzzle/seeded";

export const DIFFICULTIES = ["easy", "medium", "hard", "expert"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

/** 1: singles. 2: also locked candidates and pairs. 3: more than that. */
export type Grade = 1 | 2 | 3;

export interface Puzzle {
    readonly givens: readonly number[];
    readonly solution: readonly number[];
    readonly grade: Grade;
}

const GRADE_OF: Readonly<Record<Difficulty, Grade>> = { easy: 1, medium: 1, hard: 2, expert: 3 };
/** An easy board keeps at least this many clues; a medium one at most the other. */
export const EASY_CLUES = 42;
export const MEDIUM_CLUES = 34;
const ATTEMPTS = 300;
const ALL = 0x3fe;

export const rowOf = (cell: number): number => Math.floor(cell / 9);
export const colOf = (cell: number): number => cell % 9;
export const boxOf = (cell: number): number =>
    Math.floor(rowOf(cell) / 3) * 3 + Math.floor(colOf(cell) / 3);

const nine = Array.from({ length: 9 }, (_, index) => index);
const cells = Array.from({ length: 81 }, (_, cell) => cell);
/** The nine rows, nine columns and nine boxes. */
export const UNITS: readonly (readonly number[])[] = [rowOf, colOf, boxOf].flatMap((of) =>
    nine.map((unit) => cells.filter((cell) => of(cell) === unit))
);
/** The twenty cells that may not hold the same digit as each cell. */
export const PEERS: readonly (readonly number[])[] = cells.map((cell) =>
    cells.filter(
        (other) =>
            other !== cell &&
            (rowOf(other) === rowOf(cell) ||
                colOf(other) === colOf(cell) ||
                boxOf(other) === boxOf(cell))
    )
);

const bits = (mask: number): number => {
    let count = 0;
    for (let left = mask; left; left &= left - 1) count++;
    return count;
};
const digitOf = (mask: number): number => 31 - Math.clz32(mask);

/** The digits each empty cell may still take, as bits 1-9; 0 where filled. */
export function candidates(grid: readonly number[]): number[] {
    return grid.map((value, cell) => {
        if (value) return 0;
        let mask = ALL;
        for (const peer of PEERS[cell]!) mask &= ~(1 << grid[peer]!);
        return mask;
    });
}

/** Fills `grid` in place, trying digits in the order `random` gives, and counts
 *  solutions up to `limit`; the last one found is left in `found`. */
function search(grid: number[], limit: number, found: number[], random: Random | null): number {
    let best = -1;
    let mask = 0;
    let fewest = 10;
    for (let cell = 0; cell < 81 && fewest > 1; cell++) {
        if (grid[cell]) continue;
        let free = ALL;
        for (const peer of PEERS[cell]!) free &= ~(1 << grid[peer]!);
        const count = bits(free);
        if (count < fewest) {
            best = cell;
            mask = free;
            fewest = count;
        }
    }
    if (best < 0) {
        found.splice(0, 81, ...grid);
        return 1;
    }
    let digits = nine.map((index) => index + 1).filter((digit) => mask & (1 << digit));
    if (random) digits = shuffled(digits, random);
    let total = 0;
    for (const digit of digits) {
        grid[best] = digit;
        total += search(grid, limit - total, found, random);
        if (total >= limit) break;
    }
    grid[best] = 0;
    return total;
}

/** How many ways `grid` can be finished, counted no further than `limit`. */
export function countSolutions(grid: readonly number[], limit = 2): number {
    // A grid that already repeats a digit has none
    if (grid.some((value, cell) => value && PEERS[cell]!.some((peer) => grid[peer] === value)))
        return 0;
    return search([...grid], limit, [], null);
}

/** The next cell a single proves: one candidate, or the only place for a digit. */
function single(grid: readonly number[], options: readonly number[]) {
    for (let cell = 0; cell < 81; cell++)
        if (!grid[cell] && bits(options[cell]!) === 1)
            return { cell, digit: digitOf(options[cell]!) };
    for (const unit of UNITS)
        for (let digit = 1; digit <= 9; digit++) {
            const places = unit.filter((cell) => options[cell]! & (1 << digit));
            if (places.length === 1) return { cell: places[0]!, digit };
        }
    return null;
}

/** Strikes candidates by locked candidates and naked pairs; whether any went. */
function narrow(options: number[]): boolean {
    let changed = false;
    const strike = (cell: number, mask: number) => {
        if (!(options[cell]! & mask)) return;
        options[cell]! &= ~mask;
        changed = true;
    };
    for (const unit of UNITS) {
        for (let digit = 1; digit <= 9; digit++) {
            const bit = 1 << digit;
            const places = unit.filter((cell) => options[cell]! & bit);
            if (places.length < 2 || places.length > 3) continue;
            // All of them also share another unit, so the digit leaves the rest of it
            for (const other of UNITS)
                if (other !== unit && places.every((cell) => other.includes(cell)))
                    for (const cell of other) if (!places.includes(cell)) strike(cell, bit);
        }
        const pairs = unit.filter((cell) => bits(options[cell]!) === 2);
        for (const [index, first] of pairs.entries()) {
            const second = pairs.slice(index + 1).find((cell) => options[cell] === options[first]);
            if (second === undefined) continue;
            const mask = options[first]!;
            for (const cell of unit) if (cell !== first && cell !== second) strike(cell, mask);
        }
    }
    return changed;
}

/** The next cell logic proves and the technique it took, or null where neither
 *  singles nor pairs reach one. */
export function nextStep(
    grid: readonly number[]
): { cell: number; digit: number; grade: 1 | 2 } | null {
    const options = candidates(grid);
    let grade: 1 | 2 = 1;
    for (;;) {
        const found = single(grid, options);
        if (found) return { ...found, grade };
        if (!narrow(options)) return null;
        grade = 2;
    }
}

export function gradeOf(givens: readonly number[]): Grade {
    const grid = [...givens];
    let grade: Grade = 1;
    while (grid.includes(0)) {
        const step = nextStep(grid);
        if (!step) return 3;
        grid[step.cell] = step.digit;
        if (step.grade > grade) grade = step.grade;
    }
    return grade;
}

/** Clues taken out in pairs across the middle while one solution is left and
 *  the board stays within `most`; no fewer than `keep` clues are left. */
function dig(solution: readonly number[], random: Random, keep: number, most: Grade): number[] {
    const givens = [...solution];
    let clues = 81;
    for (const cell of shuffled(cells.slice(0, 41), random)) {
        const pair = cell === 40 ? [40] : [cell, 80 - cell];
        if (clues - pair.length < keep) continue;
        for (const each of pair) givens[each] = 0;
        // What logic can finish has one solution; past that it has to be counted
        const fine = most < 3 ? gradeOf(givens) <= most : countSolutions(givens) === 1;
        if (fine) clues -= pair.length;
        else for (const each of pair) givens[each] = solution[each]!;
    }
    return givens;
}

/** The puzzle of `seed` at `difficulty`: the same for the same two. */
export function generate(seed: string, difficulty: Difficulty): Puzzle {
    const random = seeded(`sudoku:${difficulty}:${seed}`);
    const want = GRADE_OF[difficulty];
    let best: Puzzle | null = null;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const solution: number[] = [];
        search(new Array<number>(81).fill(0), 1, solution, random);
        const givens = dig(solution, random, difficulty === "easy" ? EASY_CLUES : 0, want);
        const grade = gradeOf(givens);
        const puzzle = { givens, solution, grade };
        const clues = givens.filter(Boolean).length;
        if (grade === want && (difficulty !== "medium" || clues <= MEDIUM_CLUES)) return puzzle;
        if (!best || Math.abs(grade - want) < Math.abs(best.grade - want)) best = puzzle;
    }
    return best!;
}
