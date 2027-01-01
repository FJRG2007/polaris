/**
 * Whether a deal can be won, by a bounded depth-first search over the same
 * moves a player has. "Yes" is proof, as the search walked the game to its end;
 * "no" only says none was found within its budget.
 */

import * as table from "./layout";

const keyOf = (layout: table.Layout): string =>
    String.fromCharCode(
        ...layout.found.map((n) => 100 + n),
        ...layout.stock,
        60,
        ...layout.waste,
        ...layout.up.flatMap((pile, column) => [62, layout.down[column]!.length, ...pile])
    );

/** A card no column could still want: sending it home never costs the game. */
function safeHome(layout: table.Layout, move: table.Move): boolean {
    const column = move.from - table.PILES.column;
    const pile = move.from === table.PILES.waste ? layout.waste : layout.up[column]!;
    const card = pile.at(-1)!;
    const red = table.isRed(card);
    const others = layout.found.filter((_, suit) => table.isRed(suit * 13) !== red);
    return table.rankOf(card) <= 1 || table.rankOf(card) <= Math.min(...others);
}

interface Branch {
    readonly moves: table.Move[];
    readonly next: table.Layout;
    readonly rank: number;
}

/** Each next table worth trying, with the moves that lead to it. */
function branches(layout: table.Layout, draw: number): Branch[] {
    const out: Branch[] = [];
    const add = (rank: number, moves: table.Move[], from: table.Layout = layout) => {
        const next = table.play(from, moves.at(-1)!, draw);
        if (next) out.push({ moves, next, rank });
    };
    for (const move of table.homeMoves(layout)) {
        if (safeHome(layout, move))
            return [{ moves: [move], next: table.play(layout, move, draw)!, rank: 0 }];
        if (move.from !== table.PILES.waste) add(1, [move]);
    }
    for (let column = 0; column < table.COLUMNS; column++) {
        const pile = layout.up[column]!;
        const from = table.PILES.column + column;
        for (let count = pile.length; count >= 1; count--) {
            const whole = count === pile.length;
            // Splitting a run is only worth it where the card left behind can go home
            const under = pile[pile.length - count - 1];
            if (!whole && layout.found[table.suitOf(under!)] !== table.rankOf(under!)) continue;
            for (const to of table.targetsOf(layout, from, count)) {
                if (to < table.PILES.column) continue;
                const empty = !layout.up[to - table.PILES.column]!.length;
                if (whole && empty && !layout.down[column]!.length)
                    continue;
                add(whole ? 2 : 4, [{ from, to, count }]);
            }
        }
    }
    // Any card the stock can bring to the top of the waste
    const seen = new Set<string>();
    const draws: table.Move[] = [];
    let turned = layout;
    for (;;) {
        const key = `${turned.stock.length}.${turned.waste.length}`;
        if (seen.has(key)) break;
        seen.add(key);
        if (turned.waste.length)
            for (const to of table.targetsOf(turned, table.PILES.waste, 1))
                add(
                    to < table.PILES.column ? 1 : 3,
                    [...draws, { from: table.PILES.waste, to, count: 1 }],
                    turned
                );
        const next = table.play(turned, table.DRAW, draw);
        if (!next) break;
        turned = next;
        draws.push(table.DRAW);
    }
    return out.sort((a, b) => a.rank - b.rank);
}

/** The moves that win `layout`, or null where none were found within `budget`
 *  positions; `spent` is how many were looked at. */
export function solve(
    layout: table.Layout,
    draw: number,
    budget: number
): { moves: table.Move[] | null; spent: number } {
    const seen = new Set<string>([keyOf(layout)]);
    const path: table.Move[][] = [];
    const stack = [branches(layout, draw)];
    let spent = 0;
    while (stack.length && spent < budget) {
        const branch = stack.at(-1)!.shift();
        if (!branch) {
            stack.pop();
            path.pop();
            continue;
        }
        const key = keyOf(branch.next);
        if (seen.has(key)) continue;
        seen.add(key);
        spent += 1;
        path.push(branch.moves);
        if (table.solved(branch.next)) return { moves: path.flat(), spent };
        stack.push(branches(branch.next, draw));
    }
    return { moves: null, spent };
}
