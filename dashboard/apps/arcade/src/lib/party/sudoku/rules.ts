/**
 * Sudoku: alone, together on one board, or racing on copies of the same one.
 * The state is the server's: `sudokuView` is all a seat is ever sent, and it
 * never holds the solution.
 */

import { dayOf, pickOne, type Random } from "../puzzle/seeded";
import { DIFFICULTIES, generate, nextStep, PEERS, type Difficulty } from "./generator";
import { bounded, choice, toggle, type HouseRules, type RuleOptions } from "../rules/options";

export const SUDOKU_OPTIONS: RuleOptions = {
    players: bounded(1, 4, 2),
    mode: choice("coop", "race"),
    difficulty: choice(...DIFFICULTIES),
    mistakes: choice("count", "off"),
    daily: toggle(false)
};

/** The steps a board remembers for undo. */
const HISTORY = 200;

export type SudokuMode = "solo" | "coop" | "race";
export type SudokuEvent = "fill" | "note" | "erase" | "wrong" | "hint" | "undo";

/** What a cell held before a change. */
interface Change {
    readonly cell: number;
    readonly value: number;
    readonly note: number;
    readonly by: number;
}

export interface SudokuBoard {
    readonly values: readonly number[];
    /** Pencil marks, bits 1-9 a cell. */
    readonly notes: readonly number[];
    /** The seat that wrote each cell itself, or -1: a clue, a hint or nobody. */
    readonly by: readonly number[];
    /** One entry a move, each with every cell it changed. */
    readonly history: readonly (readonly Change[])[];
}

export interface SudokuState {
    readonly mode: SudokuMode;
    readonly players: number;
    readonly difficulty: Difficulty;
    /** Whether a wrong digit is shown and counted. */
    readonly check: boolean;
    readonly daily: boolean;
    readonly givens: readonly number[];
    readonly solution: readonly number[];
    /** One board, or one a seat in a race. */
    readonly boards: readonly SudokuBoard[];
    readonly mistakes: readonly number[];
    readonly hints: readonly number[];
    readonly last: {
        readonly seq: number;
        readonly event: SudokuEvent;
        readonly seat: number;
        readonly cell: number;
    } | null;
    readonly startedAt: number;
    readonly endedAt: number | null;
    readonly winners: readonly number[] | null;
}

export function startSudoku(
    rules: HouseRules,
    players: number,
    seed: string,
    now: number
): SudokuState {
    const mode: SudokuMode = players === 1 ? "solo" : (rules.mode as SudokuMode);
    const difficulty = rules.difficulty as Difficulty;
    const daily = rules.daily === true;
    const { givens, solution } = generate(daily ? `daily:${dayOf(now)}` : seed, difficulty);
    return {
        mode,
        players,
        difficulty,
        check: rules.mistakes !== "off",
        daily,
        givens,
        solution,
        boards: Array.from({ length: mode === "race" ? players : 1 }, () => ({
            values: givens,
            notes: new Array<number>(81).fill(0),
            by: new Array<number>(81).fill(-1),
            history: []
        })),
        mistakes: new Array<number>(players).fill(0),
        hints: new Array<number>(players).fill(0),
        last: null,
        startedAt: now,
        endedAt: null,
        winners: null
    };
}

export type SudokuMove =
    | {
          readonly type: "fill";
          readonly cell: number;
          readonly digit: number;
          readonly note?: boolean;
      }
    | { readonly type: "hint"; readonly cell?: number }
    | { readonly type: "undo" };

const boardOf = (state: SudokuState, seat: number) => (state.mode === "race" ? seat : 0);

/** Whether `seat` wrote at least half of an equal share of the digits itself,
 *  so a grid its team or its hints filled is not counted as its own. */
export function solvedByOwnHand(state: SudokuState, seat: number): boolean {
    const own = state.boards[boardOf(state, seat)]!.by.filter((each) => each === seat).length;
    const sharers = state.mode === "race" ? 1 : state.players;
    return own * sharers * 2 >= state.givens.filter((value) => !value).length;
}

/** The state after `seat` plays `move`, or null where it may not. */
export function playSudoku(
    state: SudokuState,
    seat: number,
    move: SudokuMove,
    now: number
): SudokuState | null {
    if (state.winners !== null || seat < 0 || seat >= state.players) return null;
    const at = boardOf(state, seat);
    const board = state.boards[at]!;
    const values = [...board.values];
    const notes = [...board.notes];
    const by = [...board.by];
    let history = board.history;
    let mistakes = state.mistakes;
    let hints = state.hints;
    let cell: number;
    let event: SudokuEvent;
    const keep = (changed: readonly number[]) => {
        const before = changed.map((each) => ({
            cell: each,
            value: board.values[each]!,
            note: board.notes[each]!,
            by: board.by[each]!
        }));
        history = [...history, before].slice(-HISTORY);
    };
    /** Puts a digit down and clears it from the notes it now rules out. */
    const set = (target: number, digit: number, writer: number) => {
        const cleared = digit ? PEERS[target]!.filter((peer) => notes[peer]! & (1 << digit)) : [];
        keep([target, ...cleared]);
        values[target] = digit;
        by[target] = writer;
        notes[target] = 0;
        for (const peer of cleared) notes[peer]! &= ~(1 << digit);
    };
    const count = (held: readonly number[]) =>
        held.map((each, index) => (index === seat ? each + 1 : each));

    if (move.type === "undo") {
        const step = history.at(-1);
        if (!step) return null;
        history = history.slice(0, -1);
        for (const change of step) {
            values[change.cell] = change.value;
            notes[change.cell] = change.note;
            by[change.cell] = change.by;
        }
        cell = step[0]!.cell;
        event = "undo";
    } else if (move.type === "hint") {
        // A hint in a race would be the other players' loss
        if (state.mode === "race") return null;
        const wrong = (each: number) => values[each] !== state.solution[each];
        const sound = values.map((value, each) => (wrong(each) ? 0 : value));
        const found =
            move.cell !== undefined && wrong(move.cell)
                ? move.cell
                : (nextStep(sound)?.cell ?? values.findIndex((_, each) => wrong(each)));
        if (found < 0) return null;
        cell = found;
        set(cell, state.solution[cell]!, -1);
        hints = count(hints);
        event = "hint";
    } else {
        cell = move.cell;
        const { digit } = move;
        if (state.givens[cell]) return null;
        if (move.note) {
            if (values[cell] || !digit) return null;
            keep([cell]);
            notes[cell] = notes[cell]! ^ (1 << digit);
            event = "note";
        } else {
            if (values[cell] === digit && !(digit === 0 && notes[cell])) return null;
            // A digit proven right stays
            if (state.check && values[cell] && values[cell] === state.solution[cell]) return null;
            set(cell, digit, digit ? seat : -1);
            const wrong = state.check && digit !== 0 && digit !== state.solution[cell];
            if (wrong) mistakes = count(mistakes);
            event = digit === 0 ? "erase" : wrong ? "wrong" : "fill";
        }
    }
    const boards = state.boards.map((each, index) =>
        index === at ? { values, notes, by, history } : each
    );
    const solved = values.every((value, each) => value === state.solution[each]);
    const winners = !solved
        ? null
        : state.mode === "race"
          ? [seat]
          : state.mistakes.map((_, each) => each);
    return {
        ...state,
        boards,
        mistakes,
        hints,
        last: { seq: (state.last?.seq ?? 0) + 1, event, seat, cell },
        winners,
        endedAt: winners ? now : null
    };
}

export interface SudokuView {
    readonly mode: SudokuMode;
    readonly difficulty: Difficulty;
    readonly check: boolean;
    readonly daily: boolean;
    /** Which cells came with the puzzle. */
    readonly given: readonly boolean[];
    /** Empty for somebody only watching a race. */
    readonly values: readonly number[];
    readonly notes: readonly number[];
    /** Cells holding a wrong digit, where mistakes are checked. */
    readonly wrong: readonly number[];
    /** Cells each seat has filled, out of `empty`; right ones only where checked. */
    readonly progress: readonly number[];
    readonly empty: number;
    readonly mistakes: readonly number[];
    readonly hints: readonly number[];
    readonly canUndo: boolean;
    readonly last: SudokuState["last"];
    readonly elapsedMs: number;
    readonly running: boolean;
    readonly winners: readonly number[] | null;
}

export function sudokuView(state: SudokuState, seat: number | null, now: number): SudokuView {
    const board =
        state.mode !== "race" ? state.boards[0]! : seat === null ? null : state.boards[seat]!;
    const filled = (each: SudokuBoard) =>
        each.values.filter(
            (value, cell) =>
                value && !state.givens[cell] && (!state.check || value === state.solution[cell])
        ).length;
    return {
        mode: state.mode,
        difficulty: state.difficulty,
        check: state.check,
        daily: state.daily,
        given: state.givens.map(Boolean),
        values: board?.values ?? [],
        notes: board?.notes ?? [],
        wrong:
            board && state.check
                ? board.values.flatMap((value, cell) =>
                      value && value !== state.solution[cell] ? [cell] : []
                  )
                : [],
        progress: state.mistakes.map((_, each) => filled(state.boards[boardOf(state, each)]!)),
        empty: state.givens.filter((value) => !value).length,
        mistakes: state.mistakes,
        hints: state.hints,
        canUndo: Boolean(board?.history.length),
        last: state.last,
        elapsedMs: (state.endedAt ?? now) - state.startedAt,
        running: state.winners === null,
        winners: state.winners
    };
}

/** The computer's next digit, worked out from what its seat is shown. A wrong
 *  digit left on the board is taken off first, then logic. Where that runs out,
 *  an easy team mate waits for the people, and otherwise it guesses right. */
export function sudokuBot(
    state: SudokuState,
    seat: number,
    level: "easy" | "hard",
    random: Random
): SudokuMove | null {
    if (state.winners !== null) return null;
    const view = sudokuView(state, seat, 0);
    const wrong = view.wrong[0];
    if (wrong !== undefined) return { type: "fill", cell: wrong, digit: 0 };
    const step = nextStep(view.values);
    // Without checking, a person's wrong digit may mislead the logic
    if (step && step.digit === state.solution[step.cell])
        return { type: "fill", cell: step.cell, digit: step.digit };
    if (view.mode !== "race" && level === "easy") return null;
    const open = view.values.flatMap((value, cell) =>
        value !== state.solution[cell] ? [cell] : []
    );
    if (!open.length) return null;
    const cell = pickOne(open, random);
    return { type: "fill", cell, digit: state.solution[cell]! };
}
