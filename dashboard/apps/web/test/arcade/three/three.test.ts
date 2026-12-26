import { describe, expect, it } from "vitest";
import { gridMove } from "../../../../arcade/src/lib/party/ai";
import * as engine from "../../../../arcade/src/lib/party/engine";
import {
    emptyBoard,
    THREE,
    winningLine,
    type Cell
} from "../../../../arcade/src/lib/party/rules/grid";

const player = (id: string) => ({ host: false, playerId: id });

function started() {
    const match = engine.createMatch("three");
    return engine.joinMatch(engine.joinMatch(match, { id: "a", name: "Ana" })!, {
        id: "b",
        name: "Ben"
    })!;
}

function play(match: engine.Match, moves: number[]) {
    return moves.reduce(
        (current, move, turn) =>
            engine.act(current, player(turn % 2 ? "b" : "a"), { type: "move", move }, 0)!,
        match
    );
}

describe("three in a row", () => {
    it("starts when both seats are filled, and takes no third", () => {
        const match = started();
        expect(match.phase).toBe("playing");
        expect(engine.joinMatch(match, { id: "c", name: "Cal" })).toBeNull();
    });

    it("refuses a move out of turn, on a taken cell or by a stranger", () => {
        const match = started();
        expect(engine.act(match, player("b"), { type: "move", move: 0 }, 0)).toBeNull();
        const next = play(match, [4]);
        expect(engine.act(next, player("b"), { type: "move", move: 4 }, 0)).toBeNull();
        expect(engine.act(next, player("x"), { type: "move", move: 0 }, 0)).toBeNull();
    });

    it("finds a win, scores it and lets the other start the rematch", () => {
        const done = play(started(), [0, 3, 1, 4, 2]);
        expect(done.winner).toBe(0);
        expect(done.line).toEqual([0, 1, 2]);
        expect(done.players[0]!.score).toBe(1);
        const again = engine.act(done, player("b"), { type: "rematch" }, 0)!;
        expect(again.turn).toBe(1);
        expect(again.board.every((cell) => cell === null)).toBe(true);
    });

    it("calls a full board a draw", () => {
        expect(play(started(), [0, 1, 2, 4, 3, 5, 7, 6, 8]).winner).toBe("draw");
    });

    it("does not join a row across the edge of the board", () => {
        const board: Cell[] = emptyBoard(THREE);
        board[1] = board[2] = board[3] = 0;
        expect(winningLine(board, THREE)).toBeNull();
    });

    it("has a hard computer that wins, blocks and never loses to random play", () => {
        const board: Cell[] = [0, 0, null, null, 1, null, null, null, null];
        expect(gridMove(board, THREE, 1, "hard")).toBe(2);
        let seed = 7;
        const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
        for (let game = 0; game < 10; game++) {
            let match = started();
            while (match.phase === "playing") {
                const open = match.board.flatMap((cell, index) => (cell === null ? [index] : []));
                const move =
                    match.turn === 1
                        ? gridMove(match.board, THREE, 1, "hard", random)
                        : open[Math.floor(random() * open.length)]!;
                match = engine.act(
                    match,
                    player(match.turn ? "b" : "a"),
                    { type: "move", move },
                    0
                )!;
            }
            expect(match.winner).not.toBe(0);
        }
    });
});
