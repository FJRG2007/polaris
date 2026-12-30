/**
 * The computer at chess: alpha-beta with iterative deepening, captures searched
 * until the position is quiet, and the most promising moves first. The search
 * is a generator that pauses often near the root, so whoever runs it can give
 * the thread back between slices; it is bounded by time and by positions.
 */

import * as board from "./board";
import type { ChessStrength } from "./options";
import { boardAt, seenPositions, type ChessState } from "./game";

export interface Limits {
    readonly depth: number;
    readonly ms: number;
    readonly nodes: number;
    /** How far off a move's worth may be judged, in hundredths of a pawn. */
    readonly noise: number;
}

export const LEVELS: Readonly<Record<ChessStrength, Limits>> = {
    easy: { depth: 2, ms: 300, nodes: 20_000, noise: 150 },
    medium: { depth: 4, ms: 800, nodes: 150_000, noise: 25 },
    hard: { depth: 32, ms: 1_800, nodes: 1_500_000, noise: 0 }
};

const MATE = 100_000;
const VALUE = [0, 100, 320, 330, 500, 900, 0];
/** Plies from the root that can pause; below them a subtree is small. */
const PAUSING = 3;
const QUIESCENCE_LIMIT = 8;

/** What standing on a square is worth, from the piece's own side. */
function placed(kind: number, file: number, rank: number, endgame: boolean): number {
    const center = 3.5 - Math.max(Math.abs(file - 3.5), Math.abs(rank - 3.5));
    switch (kind) {
        case board.PAWN:
            return rank * rank * 2 + (file > 1 && file < 6 ? rank * 3 : 0);
        case board.KNIGHT:
            return center * 14 - 20;
        case board.BISHOP:
            return center * 8 - 8 - (rank === 0 ? 10 : 0);
        case board.ROOK:
            return (rank === 6 ? 25 : 0) + (file === 3 || file === 4 ? 8 : 0);
        case board.QUEEN:
            return center * 4;
        default:
            return endgame
                ? center * 20 - 20
                : -rank * 20 + (rank === 0 && (file < 3 || file > 5) ? 25 : 0);
    }
}

/** The position's worth to the side to move. */
export function evaluate(position: board.Board): number {
    const { squares } = position;
    let heavy = 0;
    for (const piece of squares) {
        const kind = Math.abs(piece);
        if (kind !== board.PAWN && kind !== board.KING) heavy += VALUE[kind]!;
    }
    const endgame = heavy <= 2600;
    let total = 0;
    for (let square = 0; square < 64; square++) {
        const piece = squares[square]!;
        if (!piece) continue;
        const color = Math.sign(piece);
        const kind = Math.abs(piece);
        const rank = board.rankOf(square);
        total +=
            color *
            (VALUE[kind]! +
                placed(kind, board.fileOf(square), color === 1 ? rank : 7 - rank, endgame));
    }
    return total * position.turn;
}

interface Search {
    readonly position: board.Board;
    readonly limits: Limits;
    readonly deadline: number;
    nodes: number;
    stopped: boolean;
    /** Moves that cut a line short, by ply: worth trying early elsewhere. */
    readonly killers: number[];
}

function spent(search: Search): boolean {
    search.nodes++;
    if (search.stopped) return true;
    if (search.nodes >= search.limits.nodes) search.stopped = true;
    else if ((search.nodes & 255) === 0 && Date.now() >= search.deadline) search.stopped = true;
    return search.stopped;
}

/** Captures of the most by the least first, then promotions and killers. */
function ordered(search: Search, moves: number[], first: number, ply: number): number[] {
    const { squares } = search.position;
    const worth = (move: number) => {
        if (move === first) return 1_000_000;
        const victim =
            board.flagOf(move) === board.CASTLE ? 0 : Math.abs(squares[board.toOf(move)]!);
        let score = victim
            ? 10_000 + VALUE[victim]! * 10 - Math.abs(squares[board.fromOf(move)]!)
            : 0;
        if (board.promotionOf(move)) score += 9_000 + board.promotionOf(move);
        if (move === search.killers[ply]) score += 5_000;
        return score;
    };
    return moves
        .map((move) => [move, worth(move)] as const)
        .sort((a, b) => b[1] - a[1])
        .map(([move]) => move);
}

/** Only captures and promotions, so no line is judged in the middle of a trade. */
function quiet(search: Search, alpha: number, beta: number, depth: number): number {
    const { position } = search;
    const standing = evaluate(position);
    if (spent(search) || standing >= beta || depth === 0) return standing;
    alpha = Math.max(alpha, standing);
    const mover = position.turn;
    for (const move of ordered(search, board.pseudoMoves(position, true), 0, 0)) {
        const undo = board.make(position, move);
        if (board.inCheck(position, mover)) {
            board.unmake(position, move, undo);
            continue;
        }
        const score = -quiet(search, -beta, -alpha, depth - 1);
        board.unmake(position, move, undo);
        if (score >= beta) return score;
        alpha = Math.max(alpha, score);
    }
    return alpha;
}

function* negamax(
    search: Search,
    depth: number,
    ply: number,
    alpha: number,
    beta: number
): Generator<void, number> {
    const { position } = search;
    if (position.halfmove >= 100) return 0;
    const mover = position.turn;
    const checked = board.inCheck(position);
    // A check is looked one move further, so it is not judged half way through
    if (checked && ply < 12) depth++;
    if (depth <= 0) return quiet(search, alpha, beta, QUIESCENCE_LIMIT);
    let best = -Infinity;
    let legal = 0;
    for (const move of ordered(search, board.pseudoMoves(position), 0, ply)) {
        const undo = board.make(position, move);
        if (board.inCheck(position, mover)) {
            board.unmake(position, move, undo);
            continue;
        }
        legal++;
        let score: number;
        if (ply < PAUSING) {
            yield;
            score = -(yield* negamax(search, depth - 1, ply + 1, -beta, -alpha));
        } else score = -plain(search, depth - 1, ply + 1, -beta, -alpha);
        board.unmake(position, move, undo);
        best = Math.max(best, score);
        alpha = Math.max(alpha, score);
        if (alpha >= beta) {
            if (!undo.captured) search.killers[ply] = move;
            break;
        }
        if (spent(search)) break;
    }
    if (!legal) return checked ? -MATE + ply : 0;
    return best;
}

/** A subtree too small to pause in: below `PAUSING` nothing yields. */
function plain(search: Search, depth: number, ply: number, alpha: number, beta: number): number {
    return negamax(search, depth, ply, alpha, beta).next().value as number;
}

/** Searches the position, yielding often, and returns the move to play; null
 *  where there is none. */
export function* think(
    state: ChessState,
    strength: ChessStrength,
    random: () => number = Math.random
): Generator<void, number | null> {
    const limits = LEVELS[strength];
    const position = boardAt(state);
    const moves = board.legalMoves(position);
    if (moves.length <= 1) return moves[0] ?? null;
    const seen = seenPositions(state);
    const search: Search = {
        position,
        limits,
        deadline: Date.now() + limits.ms,
        nodes: 0,
        stopped: false,
        killers: []
    };
    let best = moves[Math.floor(random() * moves.length)]!;
    for (let depth = 1; depth <= limits.depth && !search.stopped; depth++) {
        let score = -Infinity;
        let found: number | null = null;
        for (const move of ordered(search, moves, best, 0)) {
            const undo = board.make(position, move);
            // With noise every move needs its true worth, not just a bound
            const floor = limits.noise ? -Infinity : score;
            let worth =
                (seen.get(board.positionKey(position)) ?? 0) >= 2
                    ? 0
                    : -(yield* negamax(search, depth - 1, 1, -Infinity, -floor));
            board.unmake(position, move, undo);
            // A line cut short by the limit is not to be trusted
            if (search.stopped) break;
            if (limits.noise && Math.abs(worth) < MATE / 2)
                worth += (random() - 0.5) * 2 * limits.noise;
            if (worth > score) {
                score = worth;
                found = move;
            }
            yield;
        }
        // The last best is searched first, so a depth cut short still counts
        if (found !== null) best = found;
        if (score >= MATE - 100) break;
    }
    return best;
}

/** The whole search at once, for a thread of its own. */
export function bestMove(
    state: ChessState,
    strength: ChessStrength,
    random?: () => number
): number | null {
    const search = think(state, strength, random);
    for (;;) {
        const step = search.next();
        if (step.done) return step.value;
    }
}

/** How long one slice may hold a shared thread. */
const SLICE_MS = 8;

/** The same search in slices, giving the thread back between them; null once
 *  `wanted` says nobody waits for it. */
export function thinkInSlices(
    state: ChessState,
    strength: ChessStrength,
    wanted: () => boolean = () => true
): Promise<number | null> {
    const search = think(state, strength);
    return new Promise((resolve, reject) => {
        const slice = () => {
            if (!wanted()) return resolve(null);
            try {
                const until = Date.now() + SLICE_MS;
                // Counted as well: a clock that stands still must not hold the thread
                for (let steps = 0; steps < 200 && Date.now() <= until; steps++) {
                    const step = search.next();
                    if (step.done) return resolve(step.value);
                }
            } catch (error) {
                return reject(error);
            }
            setTimeout(slice, 0);
        };
        slice();
    });
}
