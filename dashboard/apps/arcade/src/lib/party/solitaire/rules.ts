/**
 * Solitaire as a match of one: the deal, undo, the clock and what the screen is
 * sent, which holds no card still face down. A deal comes from a seed, so the
 * daily one is the same for everybody and a winnable one can be dealt again.
 */

import { solve } from "./solver";
import { dayOf, seeded, shuffled } from "../puzzle/seeded";
import { choice, toggle, type HouseRules, type RuleOptions } from "../rules/options";
import { lay, play, DRAW, PILES, solved, homeMoves, type Move, type Layout } from "./layout";

export const SOLITAIRE_OPTIONS: RuleOptions = {
    draw: choice("one", "three"),
    winnable: toggle(true),
    daily: toggle(false)
};

export const drawCount = (rules: HouseRules): number => (rules.draw === "three" ? 3 : 1);

/** Positions looked at for one deal, and for the whole search for a winnable one. */
const DEAL_BUDGET = 3000;
const SEARCH_BUDGET = 45_000;
/** Moves that can be taken back. */
const UNDO_KEPT = 200;

const deck = () => Array.from({ length: 52 }, (_, card) => card);
export const dealOf = (seed: string): Layout => lay(shuffled(deck(), seeded(seed)));

/** The first deal of `seed` that is proven winnable; `proven` is false where
 *  the search ran out first, and the seed's own deal is given. */
export function winnableDeal(seed: string, draw: number): { layout: Layout; proven: boolean } {
    let spent = 0;
    for (let attempt = 0; spent < SEARCH_BUDGET; attempt++) {
        const layout = dealOf(`${seed}:${attempt}`);
        const found = solve(layout, draw, Math.min(DEAL_BUDGET, SEARCH_BUDGET - spent));
        if (found.moves) return { layout, proven: true };
        // A dead deal is over in a few positions: each still costs something
        spent += found.spent + 50;
    }
    return { layout: dealOf(`${seed}:0`), proven: false };
}

export interface SolitaireState {
    readonly layout: Layout;
    readonly history: readonly Layout[];
    readonly draw: number;
    readonly moves: number;
    /** Whether the deal is proven winnable. */
    readonly proven: boolean;
    readonly daily: string | null;
    readonly startedAt: number | null;
    readonly endedAt: number | null;
    readonly last: {
        readonly seq: number;
        readonly event: "draw" | "move" | "home" | "undo";
    } | null;
    readonly winners: readonly number[] | null;
}

export function startSolitaire(rules: HouseRules, seed: string, now: number): SolitaireState {
    const draw = drawCount(rules);
    const daily = rules.daily === true ? dayOf(now) : null;
    const from = daily ? `daily:${daily}:${draw}` : seed;
    const dealt =
        rules.winnable === false
            ? { layout: dealOf(from), proven: false }
            : winnableDeal(from, draw);
    return {
        ...dealt,
        history: [],
        draw,
        moves: 0,
        daily,
        startedAt: null,
        endedAt: null,
        last: null,
        winners: null
    };
}

export interface SolitaireAction {
    readonly do: "draw" | "move" | "undo" | "finish";
    readonly from?: number;
    readonly to?: number;
    readonly count?: number;
}

/** Whether nothing is hidden in the columns, so the rest plays itself. */
export const canFinish = (down: readonly number[]): boolean => down.every((count) => !count);

/** Every card home, drawing as needed; null where the stock's order holds some
 *  back. */
function finishAll(layout: Layout, draw: number): Layout | null {
    let next = layout;
    let idle = 0;
    // One pass of the stock with nothing to send home means it is stuck
    while (!solved(next) && idle <= next.stock.length + next.waste.length + 1) {
        const move = homeMoves(next)[0];
        const after = play(next, move ?? DRAW, draw);
        if (!after) return null;
        idle = move ? 0 : idle + 1;
        next = after;
    }
    return solved(next) ? next : null;
}

export function solitaireAct(
    state: SolitaireState,
    action: SolitaireAction,
    now: number
): SolitaireState | null {
    if (state.winners !== null) return null;
    const seq = (state.last?.seq ?? 0) + 1;
    if (action.do === "undo") {
        const layout = state.history.at(-1);
        if (!layout) return null;
        return {
            ...state,
            layout,
            history: state.history.slice(0, -1),
            moves: state.moves + 1,
            last: { seq, event: "undo" }
        };
    }
    let layout: Layout | null = null;
    let event: "draw" | "move" | "home" = "move";
    if (action.do === "finish") {
        if (canFinish(state.layout.down.map((pile) => pile.length)))
            layout = finishAll(state.layout, state.draw);
        event = "home";
    } else if (action.do === "draw") {
        layout = play(state.layout, DRAW, state.draw);
        event = "draw";
    } else {
        const { from, to, count = 1 } = action;
        if (from === undefined || to === undefined || from === PILES.stock) return null;
        const move: Move = { from, to, count };
        layout = play(state.layout, move, state.draw);
        if (to < PILES.column) event = "home";
    }
    if (!layout) return null;
    const won = solved(layout);
    return {
        ...state,
        layout,
        history: [...state.history.slice(1 - UNDO_KEPT), state.layout],
        moves: state.moves + 1,
        startedAt: state.startedAt ?? now,
        endedAt: won ? now : null,
        last: { seq, event },
        winners: won ? [0] : null
    };
}

export interface SolitaireView {
    readonly stock: number;
    /** The waste cards on show, the one to play last. */
    readonly waste: readonly number[];
    readonly wasteCount: number;
    readonly found: readonly number[];
    /** How many cards lie face down in each column. */
    readonly down: readonly number[];
    readonly up: readonly (readonly number[])[];
    readonly draw: number;
    readonly moves: number;
    readonly canUndo: boolean;
    readonly canFinish: boolean;
    readonly proven: boolean;
    readonly daily: string | null;
    readonly elapsedMs: number;
    readonly running: boolean;
    readonly last: SolitaireState["last"];
    readonly winners: readonly number[] | null;
}

export function solitaireView(state: SolitaireState, now: number): SolitaireView {
    const { layout } = state;
    const over = state.winners !== null;
    const down = layout.down.map((pile) => pile.length);
    return {
        stock: layout.stock.length,
        waste: layout.waste.slice(-state.draw),
        wasteCount: layout.waste.length,
        found: layout.found,
        down,
        up: layout.up,
        draw: state.draw,
        moves: state.moves,
        canUndo: !over && state.history.length > 0,
        canFinish: !over && canFinish(down),
        proven: state.proven,
        daily: state.daily,
        elapsedMs: state.startedAt === null ? 0 : (state.endedAt ?? now) - state.startedAt,
        running: state.startedAt !== null && !over,
        last: state.last,
        winners: state.winners
    };
}

/** The view as a layout, its face-down cards standing as blanks, for the moves
 *  and the hint a screen works out itself. */
export function seenLayout(view: SolitaireView): Layout {
    const blanks = (count: number) => new Array<number>(count).fill(-1);
    return {
        stock: blanks(view.stock),
        waste: [...blanks(view.wasteCount - view.waste.length), ...view.waste],
        found: view.found,
        down: view.down.map(blanks),
        up: view.up
    };
}
