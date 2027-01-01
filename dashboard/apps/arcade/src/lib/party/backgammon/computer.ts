/**
 * The computer at backgammon: every way of playing the throw is scored by the
 * position it leaves, and the first move of the best one is made. All it looks
 * at is on the board, and it only ever picks from the legal moves.
 */

import * as rules from "./rules";

/** Out of 36 throws, roughly how many hit a lone checker this many pips ahead. */
const SHOTS = [0, 11, 12, 14, 15, 15, 17, 6, 6, 5, 3, 2, 3];

/** How good the position is for `side`, the other side to throw next. */
export function evaluate(sides: rules.Sides, side: rules.Side): number {
    const own = sides[side];
    const rival = sides[rules.other(side)];
    if (rules.borneOff(own) === rules.CHECKERS) return 1e6;
    let score = (rules.pipCount(rival) - rules.pipCount(own)) * 1.2;
    score += rules.borneOff(own) * 12 + rival[rules.BAR]! * 18 - own[rules.BAR]! * 18;
    // Where the enemy checkers stand on this side's points; an entering one is behind all
    const rivals = rival.flatMap((count, index) =>
        count ? [index === rules.BAR ? -1 : 23 - index] : []
    );
    const back = Math.min(...rivals);
    for (let point = 0; point < 24; point++) {
        const count = own[point]!;
        if (count >= 2) {
            score += point < 6 ? 6 : point < 12 ? 3 : 2;
            if (point < 23 && own[point + 1]! >= 2) score += 3;
            if (count > 3) score -= (count - 3) * 2;
        } else if (count === 1 && point > back) {
            const shots = rivals.reduce(
                (sum, at) => sum + (at < point ? (SHOTS[point - at] ?? 1) : 0),
                0
            );
            // Losing a checker near home costs the most
            score -= (Math.min(shots, 30) / 36) * (10 + (23 - point));
        }
    }
    return score;
}

/** The best that can be reached by playing out `dice` from `sides`. */
function best(
    sides: rules.Sides,
    side: rules.Side,
    dice: readonly number[],
    seen: Map<string, number>
): number {
    const key = `${sides[0].join()}|${sides[1].join()}|${dice.join()}`;
    const held = seen.get(key);
    if (held !== undefined) return held;
    const moves = dice.length ? rules.legalMoves(sides, side, dice) : [];
    const value = moves.length
        ? Math.max(...moves.map((move) => after(sides, side, dice, move, seen)))
        : evaluate(sides, side);
    seen.set(key, value);
    return value;
}

function after(
    sides: rules.Sides,
    side: rules.Side,
    dice: readonly number[],
    move: rules.Move,
    seen: Map<string, number>
): number {
    const rest = [...dice];
    rest.splice(rest.indexOf(move.die), 1);
    return best(rules.apply(sides, side, move)!.sides, side, rest, seen);
}

/** The checker the computer moves; the easy one often takes any legal move. */
export function chooseMove(
    state: rules.BackgammonState,
    level: "easy" | "hard",
    random: () => number
): rules.Move | null {
    const moves = rules.movesOf(state);
    if (!moves.length) return null;
    if (level === "easy" && random() < 0.4) return moves[Math.floor(random() * moves.length)]!;
    const seen = new Map<string, number>();
    const scores = moves.map((move) => after(state.sides, state.turn, state.left, move, seen));
    return moves[scores.indexOf(Math.max(...scores))]!;
}

/** How far `side` leads the race, as a share of what it still has to travel. */
function lead(state: rules.BackgammonState, side: rules.Side): number {
    const own = rules.pipCount(state.sides[side]);
    const rival = rules.pipCount(state.sides[rules.other(side)]);
    return (rival - own) / Math.max(own, 1);
}

/** What the computer does from `side`, or null where nothing waits on it. The
 *  next game of a match waits for a person to have seen this one end. */
export function botMove(
    state: rules.BackgammonState,
    side: rules.Side,
    level: "easy" | "hard",
    random: () => number
):
    | { type: "roll" }
    | { type: "move"; move: number }
    | { type: "cube"; do: rules.CubeAction }
    | null {
    if (state.winner !== null || state.step === "between" || rules.dueSide(state) !== side)
        return null;
    if (state.step === "double")
        return { type: "cube", do: lead(state, side) < -0.18 ? "drop" : "take" };
    if (state.step === "roll") {
        const ahead = lead(state, side);
        const sure = level === "hard" && ahead > 0.12 && ahead < 0.45;
        return sure && rules.mayDouble(state, side)
            ? { type: "cube", do: "double" }
            : { type: "roll" };
    }
    const move = chooseMove(state, level, random);
    return move && { type: "move", move: rules.encodeMove(move) };
}
