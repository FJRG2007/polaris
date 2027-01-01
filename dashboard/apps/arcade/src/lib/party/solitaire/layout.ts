/**
 * The table of a patience in the klondike family, as plain data and the moves
 * that are legal on it. A card is a number from 0 to 51: thirteen ranks (ace
 * first) of four suits in turn, the middle two red.
 */

export const PILES = { stock: 0, waste: 1, found: 2, column: 6 } as const;
export const COLUMNS = 7;

export const suitOf = (card: number): number => Math.floor(card / 13);
export const rankOf = (card: number): number => card % 13;
export const isRed = (card: number): boolean => suitOf(card) === 1 || suitOf(card) === 2;

export interface Layout {
    /** Top card last, as in every pile. */
    readonly stock: readonly number[];
    readonly waste: readonly number[];
    /** How many cards each suit's foundation holds, by suit. */
    readonly found: readonly number[];
    readonly down: readonly (readonly number[])[];
    readonly up: readonly (readonly number[])[];
}

export interface Move {
    readonly from: number;
    readonly to: number;
    /** How many cards, off the top of a column. */
    readonly count: number;
}

export const DRAW: Move = { from: PILES.stock, to: PILES.waste, count: 1 };

/** A deck in `order` laid out: one to seven cards a column, the last face up. */
export function lay(order: readonly number[]): Layout {
    const cards = [...order];
    const down: number[][] = [];
    const up: number[][] = [];
    for (let column = 0; column < COLUMNS; column++) {
        down.push(cards.splice(0, column));
        up.push(cards.splice(0, 1));
    }
    return { stock: cards, waste: [], found: [0, 0, 0, 0], down, up };
}

export const fitsFoundation = (found: readonly number[], card: number): boolean =>
    found[suitOf(card)] === rankOf(card);

/** Whether `card` may be set on a column showing `top`; null is an empty one. */
export const fitsColumn = (card: number, top: number | null): boolean =>
    top === null
        ? rankOf(card) === 12
        : isRed(card) !== isRed(top) && rankOf(card) === rankOf(top) - 1;

/** The table after a move, or null where it is not a legal one. `draw` is how
 *  many cards the stock turns at once. */
export function play(layout: Layout, move: Move, draw: number): Layout | null {
    const { from, to, count } = move;
    if (from === PILES.stock) {
        if (to !== PILES.waste) return null;
        if (!layout.stock.length) {
            if (!layout.waste.length) return null;
            return { ...layout, stock: [...layout.waste].reverse(), waste: [] };
        }
        const turned = layout.stock.slice(-draw).reverse();
        return {
            ...layout,
            stock: layout.stock.slice(0, -turned.length),
            waste: [...layout.waste, ...turned]
        };
    }
    if (from === to || count < 1) return null;
    const column = from - PILES.column;
    const suit = from - PILES.found;
    let cards: number[] = [];
    if (from === PILES.waste) cards = layout.waste.slice(-1);
    else if (column >= 0 && column < COLUMNS) cards = layout.up[column]!.slice(-count);
    else if (suit >= 0 && suit < 4 && layout.found[suit])
        cards = [suit * 13 + layout.found[suit]! - 1];
    if (cards.length !== count) return null;
    const first = cards[0]!;
    const target = to - PILES.column;
    const home = to - PILES.found;
    let next: Layout;
    if (home >= 0 && home < 4) {
        // Nothing goes from one foundation to another
        if (count !== 1 || (suit >= 0 && suit < 4)) return null;
        if (home !== suitOf(first) || !fitsFoundation(layout.found, first)) return null;
        next = { ...layout, found: layout.found.map((n, each) => (each === home ? n + 1 : n)) };
    } else if (target >= 0 && target < COLUMNS) {
        const top = layout.up[target]!.at(-1) ?? null;
        if (top === null && layout.down[target]!.length) return null;
        if (!fitsColumn(first, top)) return null;
        next = {
            ...layout,
            up: layout.up.map((pile, each) => (each === target ? [...pile, ...cards] : pile))
        };
    } else return null;
    if (from === PILES.waste) return { ...next, waste: next.waste.slice(0, -1) };
    if (suit >= 0 && suit < 4)
        return { ...next, found: next.found.map((n, each) => (each === suit ? n - 1 : n)) };
    const left = next.up[column]!.slice(0, -count);
    const turn = !left.length && next.down[column]!.length > 0;
    return {
        ...next,
        up: next.up.map((pile, each) =>
            each === column ? (turn ? [next.down[column]!.at(-1)!] : left) : pile
        ),
        down: next.down.map((pile, each) => (each === column && turn ? pile.slice(0, -1) : pile))
    };
}

export const solved = (layout: Layout): boolean => layout.found.every((n) => n === 13);

/** Every foundation card the waste and the columns can give right now. */
export function homeMoves(layout: Layout): Move[] {
    const moves: Move[] = [];
    const offer = (from: number, card: number | undefined) => {
        if (card !== undefined && fitsFoundation(layout.found, card))
            moves.push({ from, to: PILES.found + suitOf(card), count: 1 });
    };
    offer(PILES.waste, layout.waste.at(-1));
    layout.up.forEach((pile, column) => offer(PILES.column + column, pile.at(-1)));
    return moves;
}

/** Where the `count` cards off the top of `from` may go, foundations first. */
export function targetsOf(layout: Layout, from: number, count: number): number[] {
    const targets: number[] = [];
    for (let to = PILES.found; to < PILES.column + COLUMNS; to++)
        if (play(layout, { from, to, count }, 1)) targets.push(to);
    return targets;
}

/**
 * A move worth making, by what can be seen: a card home, a column move that
 * turns a card or frees a column, the waste onto a column, or a draw.
 */
export function hint(layout: Layout): Move | null {
    const home = homeMoves(layout)[0];
    if (home) return home;
    for (let column = 0; column < COLUMNS; column++) {
        const count = layout.up[column]!.length;
        if (!count) continue;
        const from = PILES.column + column;
        const hidden = layout.down[column]!.length;
        for (const to of targetsOf(layout, from, count)) {
            const target = to - PILES.column;
            // A king moved from one empty place to another changes nothing
            if (target >= 0 && !hidden && !layout.up[target]!.length) continue;
            return { from, to, count };
        }
    }
    const [to] = targetsOf(layout, PILES.waste, 1);
    if (to !== undefined) return { from: PILES.waste, to, count: 1 };
    return layout.stock.length || layout.waste.length ? DRAW : null;
}
