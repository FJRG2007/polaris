/**
 * Mine scout: dig every clear cell without digging a mine. Alone, together on
 * one field, racing on copies of the same field, or taking turns for points.
 * The state is the server's: `minesView` is all a seat is ever sent, and it
 * holds no mine that has not gone off before the game ends.
 */

import { dayOf, pickOne, seeded, type Random } from "../puzzle/seeded";
import { countAt, deal, deduce, flood, neighbors, type Field } from "./board";
import { bounded, choice, toggle, type HouseRules, type RuleOptions } from "../rules/options";

export const PRESETS = {
    beginner: { width: 9, height: 9, mines: 10 },
    intermediate: { width: 16, height: 16, mines: 40 },
    expert: { width: 30, height: 16, mines: 99 }
} as const;
/** The most of a field that may be mined. */
const DENSEST = 0.3;
/** What digging a mine costs in a battle. */
export const MINE_PENALTY = 5;

const custom = ["difficulty", "custom"] as const;

export const MINES_OPTIONS: RuleOptions = {
    players: bounded(1, 4, 2),
    mode: choice("coop", "race", "battle"),
    difficulty: choice("beginner", "intermediate", "expert", "custom"),
    width: { ...bounded(5, 30, 12), when: custom },
    height: { ...bounded(5, 24, 12), when: custom },
    mines: { ...bounded(1, 200, 20), when: custom },
    lives: choice("one", "three"),
    hex: toggle(false),
    noGuess: toggle(true),
    questions: toggle(true),
    daily: toggle(false)
};

/** 0 nothing, 1 a flag, 2 a question mark. */
export type Mark = 0 | 1 | 2;
export type Dig = "open" | "mark" | "chord";
export type MinesMode = "solo" | "coop" | "race" | "battle";
export type MinesEvent = "open" | "mark" | "boom";

export interface MinesBoard {
    readonly open: readonly boolean[];
    /** Mines dug up, which stay on show. */
    readonly hit: readonly number[];
}

export interface MinesState extends Field {
    readonly mode: MinesMode;
    readonly players: number;
    readonly total: number;
    readonly lives: number;
    readonly noGuess: boolean;
    readonly questions: boolean;
    readonly seed: string;
    /** Null until the first cell is dug. */
    readonly mine: readonly boolean[] | null;
    readonly solvable: boolean;
    /** One field, or one a seat in a race. */
    readonly boards: readonly MinesBoard[];
    /** One set together; one a seat in a race or a battle. */
    readonly marks: readonly (readonly Mark[])[];
    readonly turn: number;
    readonly points: readonly number[];
    readonly last: {
        readonly seq: number;
        readonly event: MinesEvent;
        readonly seat: number;
        readonly cell: number;
    } | null;
    readonly startedAt: number | null;
    readonly endedAt: number | null;
    readonly winners: readonly number[] | null;
}

export function fieldOf(rules: HouseRules): Field & { readonly mines: number } {
    const preset = PRESETS[rules.difficulty as keyof typeof PRESETS];
    const width = preset?.width ?? Number(rules.width);
    const height = preset?.height ?? Number(rules.height);
    const most = Math.min(width * height - 9, Math.floor(width * height * DENSEST));
    return {
        width,
        height,
        hex: rules.hex === true,
        mines: Math.max(1, Math.min(preset?.mines ?? Number(rules.mines), most))
    };
}

/** The middle of the field, where a race and a daily field start. */
export const centerOf = ({ width, height }: Pick<Field, "width" | "height">): number =>
    Math.floor(height / 2) * width + Math.floor(width / 2);

export function startMines(
    rules: HouseRules,
    players: number,
    starter: number,
    seed: string,
    now: number
): MinesState {
    const { mines, ...field } = fieldOf(rules);
    const mode: MinesMode = players === 1 ? "solo" : (rules.mode as MinesMode);
    const size = field.width * field.height;
    const daily = rules.daily === true;
    const boards = mode === "race" ? players : 1;
    const state: MinesState = {
        ...field,
        mode,
        players,
        total: mines,
        lives: rules.lives === "three" ? 3 : 1,
        noGuess: rules.noGuess !== false,
        questions: rules.questions !== false,
        seed: daily
            ? `daily:${dayOf(now)}:${field.width}x${field.height}:${mines}:${field.hex}`
            : seed,
        mine: null,
        solvable: false,
        boards: Array.from({ length: boards }, () => ({
            open: new Array<boolean>(size).fill(false),
            hit: []
        })),
        marks: Array.from({ length: mode === "battle" ? players : boards }, () =>
            new Array<Mark>(size).fill(0)
        ),
        turn: starter % players,
        points: Array.from({ length: players }, () => 0),
        last: null,
        startedAt: null,
        endedAt: null,
        winners: null
    };
    // Copies of one field have to start from one place, and so does a day's
    if (mode !== "race" && !daily) return state;
    const start = centerOf(state);
    const laid = lay(state, start);
    return {
        ...laid,
        startedAt: mode === "race" ? now : null,
        boards: laid.boards.map((board) => {
            const open = [...board.open];
            flood(laid, laid.mine!, open, start);
            return { ...board, open };
        })
    };
}

function lay(state: MinesState, start: number): MinesState {
    const dealt = deal(state, state.total, start, state.noGuess, seeded(state.seed));
    return { ...state, mine: dealt.mine, solvable: dealt.solvable };
}

const boardOf = (state: MinesState, seat: number) => (state.mode === "race" ? seat : 0);
const marksOf = (state: MinesState, seat: number) =>
    state.mode === "battle" || state.mode === "race" ? seat : 0;

/** Lives left on a seat's field. */
export const livesLeft = (state: MinesState, seat: number): number =>
    Math.max(0, state.lives - state.boards[boardOf(state, seat)]!.hit.length);

const opened = (board: MinesBoard) => board.open.reduce((sum, each) => sum + (each ? 1 : 0), 0);

/** The state with its winners, once there are any. */
function judge(state: MinesState, now: number): MinesState {
    const safe = state.width * state.height - state.total;
    const everyone = state.points.map((_, seat) => seat);
    const end = (winners: readonly number[]) => ({ ...state, winners, endedAt: now });
    if (state.mode === "battle") {
        if (opened(state.boards[0]!) < safe) return state;
        const best = Math.max(...state.points);
        return end(everyone.filter((seat) => state.points[seat] === best));
    }
    if (state.mode === "race") {
        const done = everyone.find((seat) => opened(state.boards[seat]!) === safe);
        if (done !== undefined) return end([done]);
        const alive = everyone.filter((seat) => livesLeft(state, seat) > 0);
        return alive.length > 1 ? state : end(alive);
    }
    if (livesLeft(state, 0) === 0) return end([]);
    return opened(state.boards[0]!) === safe ? end(everyone) : state;
}

/** The state after `seat` digs, chords or marks `cell`, or null where it may not. */
export function digMines(
    state: MinesState,
    seat: number,
    cell: number,
    what: Dig,
    now: number
): MinesState | null {
    if (state.winners !== null || seat < 0 || seat >= state.players) return null;
    if (cell < 0 || cell >= state.width * state.height) return null;
    if (state.mode === "race" && livesLeft(state, seat) === 0) return null;
    const at = boardOf(state, seat);
    const own = marksOf(state, seat);
    const board = state.boards[at]!;
    const marks = state.marks[own]!;
    const stamp = (next: MinesState, event: MinesEvent): MinesState => ({
        ...next,
        last: { seq: (state.last?.seq ?? 0) + 1, event, seat, cell }
    });
    if (what === "mark") {
        if (board.open[cell] || board.hit.includes(cell)) return null;
        const mark = ((marks[cell]! + 1) % (state.questions ? 3 : 2)) as Mark;
        const next = marks.map((each, index) => (index === cell ? mark : each));
        return stamp(
            { ...state, marks: state.marks.map((each, index) => (index === own ? next : each)) },
            "mark"
        );
    }
    if (state.mode === "battle" && state.turn !== seat) return null;
    let targets: number[];
    if (what === "chord") {
        if (!state.mine || !board.open[cell]) return null;
        const shut = neighbors(state)[cell]!.filter((each) => !board.open[each]);
        const flagged = shut.filter((each) => board.hit.includes(each) || marks[each] === 1);
        if (flagged.length !== countAt(state, state.mine, cell)) return null;
        targets = shut.filter((each) => !flagged.includes(each));
    } else {
        if (board.open[cell] || board.hit.includes(cell) || marks[cell] === 1) return null;
        targets = [cell];
    }
    if (!targets.length) return null;
    const laid = state.mine ? state : lay(state, cell);
    const mine = laid.mine!;
    const open = [...board.open];
    const hit = [...board.hit];
    // Somebody else's private flag never holds a cell shut
    const flagged = (each: number) => laid.mode !== "battle" && marks[each] === 1;
    let gained = 0;
    for (const target of targets) {
        if (mine[target]) hit.push(target);
        else gained += flood(laid, mine, open, target, flagged).length;
    }
    const boomed = hit.length - board.hit.length;
    if (!gained && !boomed) return null;
    const next: MinesState = {
        ...laid,
        startedAt: laid.startedAt ?? now,
        points: laid.points.map((score, index) =>
            index === seat && laid.mode === "battle"
                ? score + gained - boomed * MINE_PENALTY
                : score
        ),
        turn: laid.mode === "battle" ? (seat + 1) % laid.players : laid.turn,
        boards: laid.boards.map((each, index) => (index === at ? { open, hit } : each)),
        // A cell now on show needs no mark; in a race only on the field it was on
        marks: laid.marks.map((each, owner) =>
            laid.mode === "race" && owner !== own
                ? each
                : each.map((mark, index) => (open[index] || hit.includes(index) ? 0 : mark))
        )
    };
    return judge(stamp(next, boomed ? "boom" : "open"), now);
}

/** What a cell of a view holds besides its count of 0 to 8. */
export const SHUT = -1;
export const BOOM = -2;
export const MINE = -3;

export interface MinesView extends Field {
    readonly mode: MinesMode;
    readonly total: number;
    /** Empty for somebody only watching a race. */
    readonly cells: readonly number[];
    readonly marks: readonly Mark[];
    readonly turn: number;
    readonly points: readonly number[];
    /** Cells each seat's field has open, out of `safe`. */
    readonly progress: readonly number[];
    readonly safe: number;
    readonly lives: number;
    readonly livesMax: number;
    /** The field was asked to need no guess and may need one. */
    readonly guessing: boolean;
    readonly last: MinesState["last"];
    readonly elapsedMs: number;
    readonly running: boolean;
    readonly winners: readonly number[] | null;
}

export function minesView(state: MinesState, seat: number | null, now: number): MinesView {
    const over = state.winners !== null;
    const board =
        state.mode !== "race" ? state.boards[0]! : seat === null ? null : state.boards[seat]!;
    const shared = state.mode === "solo" || state.mode === "coop";
    const own = shared ? 0 : seat;
    const { width, height, hex, mode, total, turn, points, mine, last } = state;
    return {
        width,
        height,
        hex,
        mode,
        total,
        turn,
        points,
        cells: board
            ? board.open.map((open, cell) => {
                  if (board.hit.includes(cell)) return BOOM;
                  if (open) return countAt(state, mine!, cell);
                  return over && mine?.[cell] ? MINE : SHUT;
              })
            : [],
        marks: own === null ? [] : state.marks[own]!,
        progress: state.points.map((_, each) => opened(state.boards[boardOf(state, each)]!)),
        safe: width * height - total,
        lives: livesLeft(state, seat ?? 0),
        livesMax: state.lives,
        guessing: state.noGuess && mine !== null && !state.solvable,
        last,
        elapsedMs: state.startedAt === null ? 0 : (state.endedAt ?? now) - state.startedAt,
        running: state.startedAt !== null && !over,
        winners: state.winners
    };
}

/** How often an easy computer guesses though the numbers say where to dig. */
const CARELESS = 0.1;

/**
 * The computer's next dig, from what its seat is shown and nothing else. A
 * team mate digs only what the numbers prove, so the guessing stays with the
 * people.
 */
export function minesBot(
    state: MinesState,
    seat: number,
    level: "easy" | "hard",
    random: Random
): { cell: number; do: Dig } | null {
    if (state.winners !== null || (state.mode === "battle" && state.turn !== seat)) return null;
    if (state.mode === "race" && livesLeft(state, seat) === 0) return null;
    const view = minesView(state, seat, 0);
    const together = view.mode === "coop";
    if (!view.cells.some((cell) => cell >= 0 || cell === BOOM))
        return together ? null : { cell: centerOf(view), do: "open" };
    const known = new Set(view.cells.flatMap((value, cell) => (value === BOOM ? [cell] : [])));
    const numbers = view.cells.map((value) => (value >= 0 ? value : SHUT));
    const safe = new Set<number>();
    for (;;) {
        const step = deduce(view, numbers, known, view.total);
        for (const cell of step.safe) safe.add(cell);
        for (const cell of step.mines) known.add(cell);
        if (safe.size || !step.mines.size) break;
    }
    // Its own flag holds a cell; a team mate's is respected the same way
    const open = (cell: number) => view.cells[cell] === SHUT && view.marks[cell] !== 1;
    const sure = [...safe].filter(open);
    if (sure.length && (level === "hard" || together || random() >= CARELESS))
        return { cell: pickOne(sure, random), do: "open" };
    if (together) return null;
    const guesses = view.cells.flatMap((_, cell) => (open(cell) && !known.has(cell) ? [cell] : []));
    if (!guesses.length) return null;
    if (level === "easy") return { cell: pickOne(guesses, random), do: "open" };
    // The least likely mine: by the numbers beside it, or the field's share
    const around = neighbors(view);
    const share = (view.total - known.size) / guesses.length;
    const risk = (cell: number) => {
        let worst: number | null = null;
        for (const beside of around[cell]!) {
            const count = numbers[beside]!;
            if (count < 0) continue;
            const near = around[beside]!;
            const found = near.filter((each) => known.has(each)).length;
            const shut = near.filter((each) => numbers[each]! < 0 && !known.has(each)).length;
            worst = Math.max(worst ?? 0, (count - found) / shut);
        }
        return worst ?? share;
    };
    const risks = guesses.map(risk);
    const least = Math.min(...risks);
    const best = guesses.filter((_, index) => risks[index] === least);
    return { cell: pickOne(best, random), do: "open" };
}
