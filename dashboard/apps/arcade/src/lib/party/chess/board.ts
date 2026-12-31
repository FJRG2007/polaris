/**
 * The chess board and the moves on it, for standard chess and Chess960. A square
 * is `rank * 8 + file` with a1 as 0. A piece is 1 to 6 (pawn, knight, bishop,
 * rook, queen, king), negated for black.
 */

export const PAWN = 1;
export const KNIGHT = 2;
export const BISHOP = 3;
export const ROOK = 4;
export const QUEEN = 5;
export const KING = 6;

/** 1 is white, -1 is black. */
export type Color = 1 | -1;

export interface Board {
    readonly squares: Int8Array;
    turn: Color;
    /** The rook each right castles with, or -1: white king side, white queen
     *  side, black king side, black queen side. */
    castle: number[];
    /** The square a pawn can be taken on in passing, or -1. */
    passant: number;
    /** Half-moves since a capture or a pawn move. */
    halfmove: number;
    readonly kings: [number, number];
}

/** A move as one number: from, to, what a pawn becomes, and what kind it is.
 *  Castling goes from the king's square to its own rook's, which says which
 *  side it is wherever Chess960 put them. */
export const PLAIN = 0;
export const DOUBLE = 1;
export const EN_PASSANT = 2;
export const CASTLE = 3;

export const encode = (from: number, to: number, promotion = 0, flag = PLAIN): number =>
    from | (to << 6) | (promotion << 12) | (flag << 15);
export const fromOf = (move: number) => move & 63;
export const toOf = (move: number) => (move >> 6) & 63;
export const promotionOf = (move: number) => (move >> 12) & 7;
export const flagOf = (move: number) => move >> 15;

export const fileOf = (square: number) => square & 7;
export const rankOf = (square: number) => square >> 3;
export const squareName = (square: number) => `${"abcdefgh"[fileOf(square)]}${rankOf(square) + 1}`;
const kingSlot = (color: Color) => (color === 1 ? 0 : 1);

const KNIGHT_STEPS = [
    [1, 2],
    [2, 1],
    [2, -1],
    [1, -2],
    [-1, -2],
    [-2, -1],
    [-2, 1],
    [-1, 2]
] as const;
const DIAGONAL = [
    [1, 1],
    [1, -1],
    [-1, -1],
    [-1, 1]
] as const;
const STRAIGHT = [
    [1, 0],
    [0, -1],
    [-1, 0],
    [0, 1]
] as const;

/** The squares reached from each square by each step, nearest first. */
function rays(steps: readonly (readonly [number, number])[], far: boolean): number[][][] {
    return Array.from({ length: 64 }, (_, from) =>
        steps.map(([dx, dy]) => {
            const ray: number[] = [];
            let x = fileOf(from) + dx;
            let y = rankOf(from) + dy;
            while (x >= 0 && x < 8 && y >= 0 && y < 8) {
                ray.push(y * 8 + x);
                if (!far) break;
                x += dx;
                y += dy;
            }
            return ray;
        })
    );
}

const KNIGHT_RAYS = rays(KNIGHT_STEPS, false);
const KING_RAYS = rays([...DIAGONAL, ...STRAIGHT], false);
const DIAGONAL_RAYS = rays(DIAGONAL, true);
const STRAIGHT_RAYS = rays(STRAIGHT, true);

function slides(squares: Int8Array, lines: number[][], slider: number, queen: number): boolean {
    for (const ray of lines) {
        for (const to of ray) {
            const piece = squares[to]!;
            if (!piece) continue;
            if (piece === slider || piece === queen) return true;
            break;
        }
    }
    return false;
}

/** Whether a piece of `by` attacks `square`. */
export function attacked(board: Board, square: number, by: Color): boolean {
    const { squares } = board;
    const file = fileOf(square);
    const behind = square - 8 * by;
    if (behind >= 0 && behind < 64) {
        if (file > 0 && squares[behind - 1] === by * PAWN) return true;
        if (file < 7 && squares[behind + 1] === by * PAWN) return true;
    }
    for (const ray of KNIGHT_RAYS[square]!)
        if (ray.length && squares[ray[0]!] === by * KNIGHT) return true;
    for (const ray of KING_RAYS[square]!)
        if (ray.length && squares[ray[0]!] === by * KING) return true;
    return (
        slides(squares, DIAGONAL_RAYS[square]!, by * BISHOP, by * QUEEN) ||
        slides(squares, STRAIGHT_RAYS[square]!, by * ROOK, by * QUEEN)
    );
}

export const inCheck = (board: Board, color: Color = board.turn): boolean =>
    attacked(board, board.kings[kingSlot(color)]!, -color as Color);

/** Where the king and rook end up: the g and f files, or the c and d files. */
export function castleTargets(from: number, rook: number): { king: number; rook: number } {
    const base = from & 56;
    return rook > from ? { king: base + 6, rook: base + 5 } : { king: base + 2, rook: base + 3 };
}

function castles(board: Board, out: number[]) {
    const { squares, turn } = board;
    const from = board.kings[kingSlot(turn)]!;
    const first = turn === 1 ? 0 : 2;
    for (let side = first; side < first + 2; side++) {
        const rook = board.castle[side]!;
        if (rook < 0 || squares[rook] !== turn * ROOK) continue;
        const to = castleTargets(from, rook);
        const low = Math.min(from, rook, to.king, to.rook);
        const high = Math.max(from, rook, to.king, to.rook);
        let clear = true;
        for (let square = low; clear && square <= high; square++)
            clear = square === from || square === rook || !squares[square];
        if (!clear) continue;
        // Judged with both lifted: the rook may have been shielding the king
        squares[from] = 0;
        squares[rook] = 0;
        const step = to.king >= from ? 1 : -1;
        let safe = true;
        for (let square = from; safe; square += step) {
            safe = !attacked(board, square, -turn as Color);
            if (square === to.king) break;
        }
        squares[from] = turn * KING;
        squares[rook] = turn * ROOK;
        if (safe) out.push(encode(from, rook, 0, CASTLE));
    }
}

/** Every move by the rules of movement, some of which may leave the king in
 *  check; with `capturesOnly`, only those that take or promote. */
export function pseudoMoves(board: Board, capturesOnly = false): number[] {
    const { squares, turn } = board;
    const out: number[] = [];
    const push = (from: number, to: number) => {
        if (rankOf(to) === 0 || rankOf(to) === 7)
            for (const piece of [QUEEN, ROOK, BISHOP, KNIGHT]) out.push(encode(from, to, piece));
        else out.push(encode(from, to));
    };
    const walk = (from: number, lines: number[][]) => {
        for (const ray of lines) {
            for (const to of ray) {
                const there = squares[to]!;
                if (there * turn > 0) break;
                if (there || !capturesOnly) out.push(encode(from, to));
                if (there) break;
            }
        }
    };
    for (let from = 0; from < 64; from++) {
        const piece = squares[from]!;
        if (piece * turn <= 0) continue;
        const kind = piece * turn;
        if (kind === PAWN) {
            const one = from + 8 * turn;
            const file = fileOf(from);
            if (!squares[one]) {
                if (!capturesOnly || rankOf(one) === 0 || rankOf(one) === 7) push(from, one);
                const home = turn === 1 ? 1 : 6;
                if (!capturesOnly && rankOf(from) === home && !squares[one + 8 * turn])
                    out.push(encode(from, one + 8 * turn, 0, DOUBLE));
            }
            for (const side of [-1, 1]) {
                if (file + side < 0 || file + side > 7) continue;
                const to = one + side;
                if (squares[to]! * turn < 0) push(from, to);
                else if (to === board.passant) out.push(encode(from, to, 0, EN_PASSANT));
            }
        } else if (kind === KNIGHT) walk(from, KNIGHT_RAYS[from]!);
        else if (kind === KING) walk(from, KING_RAYS[from]!);
        else {
            if (kind !== ROOK) walk(from, DIAGONAL_RAYS[from]!);
            if (kind !== BISHOP) walk(from, STRAIGHT_RAYS[from]!);
        }
    }
    if (!capturesOnly) castles(board, out);
    return out;
}

export interface Undo {
    readonly captured: number;
    readonly castle: number[];
    readonly passant: number;
    readonly halfmove: number;
}

/** Plays a move in place; `unmake` takes it back. */
export function make(board: Board, move: number): Undo {
    const { squares, turn } = board;
    const from = fromOf(move);
    const to = toOf(move);
    const flag = flagOf(move);
    const piece = squares[from]!;
    const taken = flag === CASTLE ? 0 : flag === EN_PASSANT ? -turn * PAWN : squares[to]!;
    const undo: Undo = {
        captured: taken,
        castle: board.castle,
        passant: board.passant,
        halfmove: board.halfmove
    };
    const slot = kingSlot(turn);
    board.halfmove = taken || piece === turn * PAWN ? 0 : board.halfmove + 1;
    board.passant = flag === DOUBLE ? from + 8 * turn : -1;
    squares[from] = 0;
    if (flag === CASTLE) {
        const target = castleTargets(from, to);
        squares[to] = 0;
        squares[target.king] = turn * KING;
        squares[target.rook] = turn * ROOK;
        board.kings[slot] = target.king;
    } else {
        if (flag === EN_PASSANT) squares[to - 8 * turn] = 0;
        const promotion = promotionOf(move);
        squares[to] = promotion ? turn * promotion : piece;
        if (piece === turn * KING) board.kings[slot] = to;
    }
    let castle = board.castle;
    for (let side = 0; side < 4; side++) {
        const rook = castle[side]!;
        if (rook < 0) continue;
        if ((side >> 1 === slot && piece === turn * KING) || rook === from || rook === to) {
            if (castle === board.castle) castle = [...castle];
            castle[side] = -1;
        }
    }
    board.castle = castle;
    board.turn = -turn as Color;
    return undo;
}

export function unmake(board: Board, move: number, undo: Undo): void {
    const { squares } = board;
    const turn = -board.turn as Color;
    const from = fromOf(move);
    const to = toOf(move);
    const flag = flagOf(move);
    const slot = kingSlot(turn);
    board.turn = turn;
    board.castle = undo.castle;
    board.passant = undo.passant;
    board.halfmove = undo.halfmove;
    if (flag === CASTLE) {
        const target = castleTargets(from, to);
        squares[target.king] = 0;
        squares[target.rook] = 0;
        squares[from] = turn * KING;
        squares[to] = turn * ROOK;
        board.kings[slot] = from;
        return;
    }
    const piece = promotionOf(move) ? turn * PAWN : squares[to]!;
    squares[from] = piece;
    squares[to] = flag === EN_PASSANT ? 0 : undo.captured;
    if (flag === EN_PASSANT) squares[to - 8 * turn] = undo.captured;
    if (piece === turn * KING) board.kings[slot] = from;
}

export function legalMoves(board: Board): number[] {
    const mover = board.turn;
    return pseudoMoves(board).filter((move) => {
        const undo = make(board, move);
        const safe = !inCheck(board, mover);
        unmake(board, move, undo);
        return safe;
    });
}

/** The leaf positions `depth` moves deep: what a move generator is checked by. */
export function perft(board: Board, depth: number): number {
    if (depth === 0) return 1;
    const mover = board.turn;
    let total = 0;
    for (const move of pseudoMoves(board)) {
        const undo = make(board, move);
        if (!inCheck(board, mover)) total += perft(board, depth - 1);
        unmake(board, move, undo);
    }
    return total;
}

const LETTERS = " pnbrqk";

/** A position from FEN. Castling takes `KQkq`, meaning the outermost rook on
 *  that side, which covers Chess960 too. */
export function fromFen(fen: string): Board {
    const [rows = "", turn = "w", rights = "-", passant = "-", half = "0"] = fen.split(" ");
    const squares = new Int8Array(64);
    const kings: [number, number] = [0, 0];
    for (const [index, row] of rows.split("/").entries()) {
        let file = 0;
        for (const letter of row) {
            if (/\d/.test(letter)) {
                file += Number(letter);
                continue;
            }
            const square = (7 - index) * 8 + file++;
            const color: Color = letter === letter.toLowerCase() ? -1 : 1;
            const kind = LETTERS.indexOf(letter.toLowerCase());
            squares[square] = color * kind;
            if (kind === KING) kings[kingSlot(color)] = square;
        }
    }
    const outermost = (color: Color, direction: 1 | -1) => {
        const base = color === 1 ? 0 : 56;
        const king = kings[kingSlot(color)]!;
        for (let square = direction === 1 ? base + 7 : base; square !== king; square -= direction)
            if (squares[square] === color * ROOK) return square;
        return -1;
    };
    return {
        squares,
        turn: turn === "b" ? -1 : 1,
        castle: [
            rights.includes("K") ? outermost(1, 1) : -1,
            rights.includes("Q") ? outermost(1, -1) : -1,
            rights.includes("k") ? outermost(-1, 1) : -1,
            rights.includes("q") ? outermost(-1, -1) : -1
        ],
        passant:
            passant === "-" ? -1 : (Number(passant[1]) - 1) * 8 + "abcdefgh".indexOf(passant[0]!),
        halfmove: Number(half),
        kings
    };
}

/** The standard array is number 518 of the 960 starting ones. */
export const STANDARD_START = 518;

const KNIGHT_PLACES = [
    [0, 1],
    [0, 2],
    [0, 3],
    [0, 4],
    [1, 2],
    [1, 3],
    [1, 4],
    [2, 3],
    [2, 4],
    [3, 4]
] as const;

/** The back rank of starting position `index` (0 to 959), by Scharnagl's
 *  numbering. */
export function backRank(index: number): number[] {
    const rank = new Array<number>(8).fill(0);
    let rest = index;
    rank[(rest % 4) * 2 + 1] = BISHOP;
    rest = Math.floor(rest / 4);
    rank[(rest % 4) * 2] = BISHOP;
    rest = Math.floor(rest / 4);
    const free = () => rank.flatMap((piece, file) => (piece ? [] : [file]));
    rank[free()[rest % 6]!] = QUEEN;
    const [first, second] = KNIGHT_PLACES[Math.floor(rest / 6)]!;
    const open = free();
    rank[open[first]!] = KNIGHT;
    rank[open[second]!] = KNIGHT;
    for (const [order, file] of free().entries()) rank[file] = order === 1 ? KING : ROOK;
    return rank;
}

export function startFen(index: number = STANDARD_START): string {
    const rank = backRank(index)
        .map((piece) => LETTERS[piece]!)
        .join("");
    return `${rank}/pppppppp/8/8/8/8/PPPPPPPP/${rank.toUpperCase()} w KQkq - 0 1`;
}

export const startBoard = (index: number = STANDARD_START): Board => fromFen(startFen(index));

/** What two positions must share to count as the same one. */
export function positionKey(board: Board): string {
    // Only a square a pawn could really take on tells two positions apart
    const passant =
        board.passant >= 0 && legalMoves(board).some((move) => flagOf(move) === EN_PASSANT)
            ? board.passant
            : -1;
    return `${board.squares.join("")},${board.turn},${board.castle.join(".")},${passant}`;
}

/** Whether neither side could ever give mate: bare kings, one minor piece, or
 *  only bishops that all stand on one color. */
export function insufficientMaterial(board: Board): boolean {
    let knights = 0;
    const bishops: number[] = [];
    for (let square = 0; square < 64; square++) {
        const kind = Math.abs(board.squares[square]!);
        if (kind === PAWN || kind === ROOK || kind === QUEEN) return false;
        if (kind === KNIGHT) knights++;
        if (kind === BISHOP) bishops.push((fileOf(square) + rankOf(square)) % 2);
    }
    if (knights) return knights === 1 && bishops.length === 0;
    return bishops.every((shade) => shade === bishops[0]);
}

export const bareKing = (board: Board, color: Color): boolean =>
    board.squares.every((piece) => piece * color <= 0 || Math.abs(piece) === KING);
