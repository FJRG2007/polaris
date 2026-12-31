/** The chess move generator against published perft counts, and the rules that
 *  are easy to get wrong. */

import { describe, expect, it } from "vitest";
import * as game from "../../../../arcade/src/lib/party/chess/game";
import * as board from "../../../../arcade/src/lib/party/chess/board";

const square = (name: string) => (Number(name[1]) - 1) * 8 + "abcdefgh".indexOf(name[0]!);
const move = (from: string, to: string) => square(from) * 64 + square(to);

/** Plays moves written as `e2e4`, or `a7a8q` to promote. */
function play(moves: string, state = game.newChess(board.STANDARD_START, false, 0)) {
    let played: game.Played = { state, turn: 0, winner: null };
    for (const each of moves.split(" ")) {
        const next = game.playChess(
            played.state,
            move(each.slice(0, 2), each.slice(2, 4)),
            (each[4] as game.Promotion | undefined) ?? undefined
        );
        if (!next) throw new Error(`refused ${each} after ${played.state.san.join(" ")}`);
        played = next;
    }
    return played;
}

const legal = (fen: string) =>
    board.legalMoves(board.fromFen(fen)).map((each) => ({
        from: board.squareName(board.fromOf(each)),
        to: board.squareName(board.toOf(each)),
        flag: board.flagOf(each),
        each
    }));

describe("perft", () => {
    it.each([
        ["start", board.startFen(), 4, 197_281],
        ["kiwipete", "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1", 3, 97_862],
        ["en passant and pins", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1", 4, 43_238],
        ["promotions", "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1", 3, 9_467],
        ["discovered checks", "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8", 3, 62_379],
        // Chess960 start positions, as published with the variant's perft suite
        ["960 one", "bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9", 3, 12_189]
    ])("%s at depth %i", (name, fen, depth, nodes) => {
        // Shredder castling letters name the same outermost rooks here
        const position = board.fromFen(
            name === "960 one" ? fen.replace("HFhf", "KQkq") : fen
        );
        expect(board.perft(position, depth)).toBe(nodes);
    });
});

describe("castling", () => {
    const castles = (fen: string) => legal(fen).filter((each) => each.flag === board.CASTLE);

    it("is refused out of, through and into check", () => {
        expect(castles("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1")).toHaveLength(2);
        expect(castles("4k3/8/8/8/4r3/8/8/R3K2R w KQ - 0 1")).toHaveLength(0);
        expect(castles("4k3/8/8/8/5r2/8/8/R3K2R w KQ - 0 1")).toHaveLength(1);
        expect(castles("4k3/8/8/8/6r1/8/8/R3K2R w KQ - 0 1")).toHaveLength(1);
    });

    it("works from Chess960 squares and ends where the rules say", () => {
        const position = board.fromFen("4k3/8/8/8/8/8/8/1RK3R1 w KQ - 0 1");
        for (const each of board.legalMoves(position)) {
            if (board.flagOf(each) !== board.CASTLE) continue;
            const before = position.squares.join();
            const undo = board.make(position, each);
            const short = board.toOf(each) > board.fromOf(each);
            expect(position.squares[square(short ? "g1" : "c1")]).toBe(board.KING);
            expect(position.squares[square(short ? "f1" : "d1")]).toBe(board.ROOK);
            board.unmake(position, each, undo);
            expect(position.squares.join()).toBe(before);
        }
    });

    it("sees the attack the castling rook was hiding", () => {
        // The king stays on c1 and the rook leaves b1, opening the rank to a1
        expect(castles("4k3/8/8/8/8/8/8/rRK5 w Q - 0 1")).toHaveLength(0);
    });

    it("numbers the 960 starting positions, each with one of every rule", () => {
        const letters = " PNBRQK";
        expect(board.backRank(518).map((each) => letters[each]).join("")).toBe("RNBQKBNR");
        const all = new Set<string>();
        for (let index = 0; index < 960; index++) {
            const rank = board.backRank(index);
            const at = (kind: number) => rank.flatMap((piece, file) => (piece === kind ? [file] : []));
            const [first, second] = at(board.BISHOP);
            expect((first! + second!) % 2).toBe(1);
            const king = at(board.KING)[0]!;
            const [left, right] = at(board.ROOK);
            expect(left! < king && king < right!).toBe(true);
            all.add(rank.join(""));
        }
        expect(all.size).toBe(960);
    });
});

describe("notation and endings", () => {
    it("takes en passant only on the very next move", () => {
        const taken = play("e2e4 a7a6 e4e5 d7d5 e5d6");
        expect(taken.state.san.at(-1)).toBe("exd6");
        expect(game.boardAt(taken.state).squares[square("d5")]).toBe(0);
        expect(game.playChess(play("e2e4 a7a6 e4e5 d7d5 h2h3 h7h6").state, move("e5", "d6"))).toBeNull();
    });

    it("promotes to the chosen piece, and only to one of the four", () => {
        const before = play("a2a4 b7b5 a4b5 a7a6 b5a6 h7h6 a6a7 h6h5").state;
        expect(game.playChess(before, move("a7", "b8"))).toBeNull();
        const made = play("a7b8n", before);
        expect(made.state.san.at(-1)).toBe("axb8=N");
    });

    it("writes checkmate and names the winner", () => {
        const mate = play("f2f3 e7e5 g2g4 d8h4");
        expect(mate.state.san.at(-1)).toBe("Qh4#");
        expect(mate.state.reason).toBe("checkmate");
        expect(mate.winner).toBe(1);
    });

    it("tells two knights apart and writes castling", () => {
        const developed = play("g1f3 g8f6 d2d3 d7d6 b1d2 b8d7");
        expect(developed.state.san.slice(4)).toEqual(["Nbd2", "Nbd7"]);
        const castled = play("e2e4 e7e5 g1f3 b8c6 f1c4 g8f6 e1h1");
        expect(castled.state.san.at(-1)).toBe("O-O");
    });

    it("draws on the third time the same position stands", () => {
        const twice = play("g1f3 g8f6 f3g1 f6g8 g1f3 g8f6 f3g1");
        expect(twice.state.reason).toBeNull();
        const third = play("f6g8", twice.state);
        expect(third.state.reason).toBe("repetition");
        expect(third.winner).toBe("draw");
    });

    it("knows stalemate, fifty moves and dead material", () => {
        const stale = board.fromFen("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
        expect(board.legalMoves(stale)).toHaveLength(0);
        expect(board.inCheck(stale)).toBe(false);
        for (const [fen, dead] of [
            ["4k3/8/8/8/8/8/8/4K3 w - - 0 1", true],
            ["4k3/8/8/8/8/8/8/3NK3 w - - 0 1", true],
            ["4kb2/8/8/8/8/8/8/2B1K3 w - - 0 1", true],
            ["2b1k3/8/8/8/8/8/8/2B1K3 w - - 0 1", false],
            ["4k3/8/8/8/8/8/8/2NNK3 w - - 0 1", false],
            ["4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", false]
        ] as const)
            expect(board.insufficientMaterial(board.fromFen(fen)), fen).toBe(dead);
    });

    it("counts fifty moves from the last capture or pawn move", () => {
        const position = board.fromFen("4k3/8/8/8/8/8/4P3/R3K3 w - - 99 80");
        const rook = board.encode(square("a1"), square("a2"));
        const undo = board.make(position, rook);
        expect(position.halfmove).toBe(100);
        board.unmake(position, rook, undo);
        board.make(position, board.encode(square("e2"), square("e3")));
        expect(position.halfmove).toBe(0);
    });

    it("exports PGN with its result and, for Chess960, its start", () => {
        const mate = play("f2f3 e7e5 g2g4 d8h4");
        const pgn = game.toPgn(mate.state, {
            white: 'A "quoted" name',
            black: "Ben",
            winner: 1,
            date: new Date(2026, 0, 5)
        });
        expect(pgn).toContain('[White "A \\"quoted\\" name"]');
        expect(pgn).toContain('[Date "2026.01.05"]');
        expect(pgn).toContain("1. f3 e5 2. g4 Qh4# 0-1");
        const shuffled = game.toPgn(game.newChess(0, true, 0), {
            white: "A",
            black: "B",
            winner: null,
            date: new Date()
        });
        expect(shuffled).toContain('[FEN "bbqnnrkr/pppppppp/8/8/8/8/PPPPPPPP/BBQNNRKR w KQkq - 0 1"]');
    });
});
