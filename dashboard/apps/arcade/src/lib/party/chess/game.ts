/**
 * A chess game as plain data, so it travels to every screen as it is: where it
 * started and the moves made. Every position, the notation and the draw rules
 * are read back from those.
 */

import * as board from "./board";

export type ChessSeat = 0 | 1;

export type ChessReason =
    | "checkmate"
    | "stalemate"
    | "repetition"
    | "fifty"
    | "material"
    | "agreement"
    | "resign"
    | "time"
    | "timeMaterial";

export interface ChessState {
    /** The starting position's number, 0 to 959. */
    readonly start: number;
    readonly chess960: boolean;
    /** The seat playing white. */
    readonly white: ChessSeat;
    readonly moves: readonly number[];
    /** Each move in standard algebraic notation. */
    readonly san: readonly string[];
    /** A draw or a takeback asked for and not yet answered. */
    readonly offer: { readonly kind: "draw" | "takeback"; readonly by: ChessSeat } | null;
    readonly reason: ChessReason | null;
}

export function newChess(start: number, chess960: boolean, white: ChessSeat): ChessState {
    return { start, chess960, white, moves: [], san: [], offer: null, reason: null };
}

/** The position after the first `plies` moves, all of them where left out. */
export function boardAt(state: ChessState, plies = state.moves.length): board.Board {
    const position = board.startBoard(state.start);
    for (const move of state.moves.slice(0, plies)) board.make(position, move);
    return position;
}

/** The seat that plays a color in this game. */
export const seatOf = (state: ChessState, color: board.Color): ChessSeat =>
    color === 1 ? state.white : state.white === 0 ? 1 : 0;

export type Promotion = "q" | "r" | "b" | "n";
export const PROMOTIONS: Readonly<Record<Promotion, number>> = {
    q: board.QUEEN,
    r: board.ROOK,
    b: board.BISHOP,
    n: board.KNIGHT
};

/** The legal move a player means by `from * 64 + to`, or null. Castling is the
 *  king taking its own rook. */
export function findMove(
    position: board.Board,
    move: number,
    promotion?: Promotion
): number | null {
    const from = Math.floor(move / 64);
    const to = move % 64;
    const wanted = promotion ? PROMOTIONS[promotion] : 0;
    return (
        board
            .legalMoves(position)
            .find(
                (each) =>
                    board.fromOf(each) === from &&
                    board.toOf(each) === to &&
                    board.promotionOf(each) === wanted
            ) ?? null
    );
}

const SAN_LETTERS = ["", "", "N", "B", "R", "Q", "K"];

export function sanOf(position: board.Board, move: number): string {
    const from = board.fromOf(move);
    const to = board.toOf(move);
    const flag = board.flagOf(move);
    const kind = Math.abs(position.squares[from]!);
    let text: string;
    if (flag === board.CASTLE) text = to > from ? "O-O" : "O-O-O";
    else {
        const takes = position.squares[to] !== 0 || flag === board.EN_PASSANT;
        let origin = "";
        if (kind === board.PAWN) origin = takes ? board.squareName(from)[0]! : "";
        else {
            const others = board
                .legalMoves(position)
                .filter(
                    (each) =>
                        board.fromOf(each) !== from &&
                        board.toOf(each) === to &&
                        board.flagOf(each) !== board.CASTLE &&
                        Math.abs(position.squares[board.fromOf(each)]!) === kind
                )
                .map(board.fromOf);
            if (others.length) {
                const name = board.squareName(from);
                const file = others.some((each) => board.fileOf(each) === board.fileOf(from));
                const rank = others.some((each) => board.rankOf(each) === board.rankOf(from));
                origin = !file ? name[0]! : !rank ? name[1]! : name;
            }
        }
        const promotion = board.promotionOf(move);
        text = `${SAN_LETTERS[kind]}${origin}${takes ? "x" : ""}${board.squareName(to)}${
            promotion ? `=${SAN_LETTERS[promotion]}` : ""
        }`;
    }
    const undo = board.make(position, move);
    if (board.inCheck(position)) text += board.legalMoves(position).length ? "+" : "#";
    board.unmake(position, move, undo);
    return text;
}

/** How often each position has stood so far, the current one included. */
export function seenPositions(state: ChessState): Map<string, number> {
    const position = board.startBoard(state.start);
    const seen = new Map([[board.positionKey(position), 1]]);
    for (const move of state.moves) {
        board.make(position, move);
        const key = board.positionKey(position);
        seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    return seen;
}

/** Why the game is over in this position, or null while it goes on. */
function ending(state: ChessState, position: board.Board): ChessReason | null {
    if (board.legalMoves(position).length === 0)
        return board.inCheck(position) ? "checkmate" : "stalemate";
    if (board.insufficientMaterial(position)) return "material";
    if (position.halfmove >= 100) return "fifty";
    return (seenPositions(state).get(board.positionKey(position)) ?? 0) >= 3 ? "repetition" : null;
}

export interface Played {
    readonly state: ChessState;
    /** The seat now to move. */
    readonly turn: ChessSeat;
    /** Set once the move ends the game. */
    readonly winner: ChessSeat | "draw" | null;
}

/** The game after a move by the side to move, or null where it is not allowed. */
export function playChess(state: ChessState, move: number, promotion?: Promotion): Played | null {
    if (state.reason) return null;
    const position = boardAt(state);
    const found = findMove(position, move, promotion);
    if (found === null) return null;
    const mover = seatOf(state, position.turn);
    const notation = sanOf(position, found);
    board.make(position, found);
    const next: ChessState = {
        ...state,
        moves: [...state.moves, found],
        san: [...state.san, notation],
        // A draw offered with a move stands; moving answers anything else with no
        offer: state.offer?.kind === "draw" && state.offer.by === mover ? state.offer : null
    };
    const reason = ending(next, position);
    return {
        state: { ...next, reason, offer: reason ? null : next.offer },
        turn: seatOf(next, position.turn),
        winner: reason === "checkmate" ? mover : reason ? "draw" : null
    };
}

/** How many half-moves a takeback asked by `seat` undoes: its own last move,
 *  and the reply to it where one was made. 0 where it has made none. */
export function takebackPlies(state: ChessState, seat: ChessSeat): number {
    const toMove = seatOf(state, state.moves.length % 2 === 0 ? 1 : -1);
    const plies = toMove === seat ? 2 : 1;
    return state.moves.length >= plies ? plies : 0;
}

export function takeBack(state: ChessState, plies: number): ChessState {
    return {
        ...state,
        moves: state.moves.slice(0, -plies),
        san: state.san.slice(0, -plies),
        offer: null
    };
}

/** What each color has lost, strongest first: piece kinds 1 to 5. */
export function captured(state: ChessState, plies = state.moves.length) {
    const position = board.startBoard(state.start);
    const lost = { white: [] as number[], black: [] as number[] };
    for (const move of state.moves.slice(0, plies)) {
        const { captured: piece } = board.make(position, move);
        if (piece > 0) lost.white.push(piece);
        else if (piece < 0) lost.black.push(-piece);
    }
    lost.white.sort((a, b) => b - a);
    lost.black.sort((a, b) => b - a);
    return lost;
}

const PIECE_VALUES = [0, 1, 3, 3, 5, 9, 0];

/** White's material on the board minus black's, in pawns. */
export function materialBalance(position: board.Board): number {
    return position.squares.reduce(
        (sum, piece) => sum + Math.sign(piece) * PIECE_VALUES[Math.abs(piece)]!,
        0
    );
}

const escapeTag = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/[\\"]/g, "\\$&");

export function toPgn(
    state: ChessState,
    info: { white: string; black: string; winner: ChessSeat | "draw" | null; date: Date }
): string {
    const result =
        info.winner === null
            ? "*"
            : info.winner === "draw"
              ? "1/2-1/2"
              : info.winner === state.white
                ? "1-0"
                : "0-1";
    const two = (value: number) => String(value).padStart(2, "0");
    const { date } = info;
    const tags: [string, string][] = [
        ["Event", "Casual game"],
        ["Site", "Polaris"],
        ["Date", `${date.getFullYear()}.${two(date.getMonth() + 1)}.${two(date.getDate())}`],
        ["Round", "-"],
        ["White", info.white],
        ["Black", info.black],
        ["Result", result]
    ];
    if (state.chess960)
        tags.push(["Variant", "Chess960"], ["SetUp", "1"], ["FEN", board.startFen(state.start)]);
    const words = state.san.flatMap((san, ply) =>
        ply % 2 === 0 ? [`${ply / 2 + 1}.`, san] : [san]
    );
    words.push(result);
    const lines = [""];
    for (const word of words) {
        const line = lines[lines.length - 1]!;
        if (line && line.length + word.length >= 80) lines.push(word);
        else lines[lines.length - 1] = line ? `${line} ${word}` : word;
    }
    const head = tags.map(([name, value]) => `[${name} "${escapeTag(value)}"]`).join("\n");
    return `${head}\n\n${lines.join("\n")}\n`;
}
