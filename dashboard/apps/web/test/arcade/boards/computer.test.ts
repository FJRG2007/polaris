/** The computer in the board classics, and those games in a match. */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as store from "../../../../arcade/src/lib/party/match-store";
import * as base from "../../../../arcade/src/lib/party/boards/types";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { boardMove } from "../../../../arcade/src/lib/party/boards/computer";
import { playMove, RULES } from "../../../../arcade/src/lib/party/boards/rules";
import { THINK_MS, computerAction } from "../../../../arcade/src/lib/party/computer";

/** The same numbers every run. */
function seeded(seed: number) {
    let state = seed;
    return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

/** A whole game between two levels; every move offered has to be legal. */
function game(kind: base.BoardKind, levels: ("easy" | "hard")[], first: base.Seat, seed: number) {
    const random = seeded(seed);
    let position = RULES[kind].start(first);
    for (let turn = 0; turn < 600 && position.winner === null; turn++) {
        const move = boardMove(kind, position, levels[position.turn]!, random);
        const next = playMove(kind, position, move);
        expect(next, `${kind} move ${move} on turn ${turn}`).not.toBeNull();
        position = next!;
    }
    return position.winner;
}

describe("the computer", () => {
    for (const kind of base.BOARD_KINDS) {
        it(`plays ${kind} to the end by the rules, and better on hard`, () => {
            let wins = 0;
            const games = 6;
            for (let round = 0; round < games; round++) {
                // Each level holds each seat, and each of them starts
                const hard = (round % 2) as base.Seat;
                const levels: ("easy" | "hard")[] = hard === 0 ? ["hard", "easy"] : ["easy", "hard"];
                const winner = game(kind, levels, round % 4 < 2 ? 0 : 1, 1000 + round);
                expect(winner).not.toBeNull();
                if (winner === hard) wins++;
            }
            expect(wins).toBeGreaterThanOrEqual(5);
        }, 120_000);
    }

    it("takes a win in gomoku on either level and blocks one", () => {
        const cells = new Array<number>(225).fill(base.EMPTY);
        for (const cell of [0, 1, 2, 3]) cells[cell] = 0;
        for (const level of ["easy", "hard"] as const) {
            expect(boardMove("gomoku", base.freshPosition(cells, 0), level)).toBe(4);
            expect(boardMove("gomoku", base.freshPosition(cells, 1), level)).toBe(4);
        }
    });
});

const host = (id: string) => ({ host: true, playerId: id });

function seated(kind: base.BoardKind) {
    let match = engine.createMatch(kind, {});
    for (const id of ["0", "1"]) match = engine.joinMatch(match, { id, name: id })!;
    return match;
}

describe("a board classic in a match", () => {
    it("starts with its position and refuses a move out of turn or not offered", () => {
        for (const kind of base.BOARD_KINDS) {
            const match = seated(kind);
            expect(match.phase).toBe("playing");
            const move = RULES[kind].moves(match.position!)[0]!;
            expect(engine.act(match, host("1"), { type: "move", move }, 0)).toBeNull();
            expect(engine.act(match, host("0"), { type: "move", move: 4095 }, 0)).toBeNull();
            const next = engine.act(match, host("0"), { type: "move", move }, 0)!;
            expect(engine.viewFor(next, host("1"), 0).position!.ply).toBe(1);
        }
        expect(actionSchema.safeParse({ type: "move", move: 4096 }).success).toBe(false);
    });

    it("scores the winner and starts the other player on a rematch", () => {
        let match = seated("gomoku");
        for (const move of [0, 15, 1, 16, 2, 17, 3, 18, 4]) {
            match = engine.act(match, host(String(match.turn)), { type: "move", move }, 0)!;
        }
        expect(match.phase).toBe("over");
        expect(match.winner).toBe(0);
        expect(match.line).toEqual([0, 1, 2, 3, 4]);
        expect(match.players[0]!.score).toBe(1);
        const again = engine.act(match, host("0"), { type: "rematch" }, 0)!;
        expect(again.turn).toBe(1);
        expect(again.position!.cells.every((c) => c === base.EMPTY)).toBe(true);
    });

    it("keeps the turn where the game gives another one", () => {
        const match = seated("mancala");
        const next = engine.act(match, host("0"), { type: "move", move: 2 }, 0)!;
        expect(next.turn).toBe(0);
    });

    it("gives the computer only its own turn", () => {
        const match = seated("reversi");
        expect(computerAction(match, 1, "hard")).toBeNull();
        const action = computerAction(match, 0, "hard")!;
        expect(engine.act(match, host("0"), action, 0)).not.toBeNull();
    });
});

describe("a board classic hosted by the server", () => {
    afterEach(() => {
        store.resetMatches();
        vi.useRealTimers();
    });

    it("has the computer answer a phone's move", () => {
        vi.useFakeTimers();
        const opened = store.openMatch({
            kind: "checkers",
            ownerId: "owner",
            quiz: null,
            guests: true,
            playAs: "Ana"
        })!;
        let view: engine.MatchView | null = null;
        store.watchMatch(
            opened.code,
            opened.token,
            (event) => {
                if (event.type === "view") view = event.view;
            },
            () => undefined
        );
        store.actInMatch(opened.code, opened.token, {
            type: "computer",
            level: "hard",
            name: "Box"
        });
        vi.advanceTimersByTime(200);
        const move = RULES.checkers.moves(view!.position!)[0]!;
        expect(store.actInMatch(opened.code, opened.token, { type: "move", move })).toBe("ok");
        vi.advanceTimersByTime(THINK_MS + 200);
        expect(view!.position!.ply).toBe(2);
        expect(view!.turn).toBe(0);
    });
});

describe("a board classic on the clock", () => {
    it("banks the time spent, also when the same player goes again, and refuses a late move", () => {
        let match = engine.createMatch("mancala");
        match = engine.joinMatch(match, { id: "host", name: "Ana" }, 0)!;
        match = engine.act(match, { playerId: "host", host: true }, { type: "clock", minutes: 1 }, 0)!;
        match = engine.joinMatch(match, { id: "guest", name: "Ben" }, 0)!;
        const ana = { playerId: "host", host: true };
        // Pit 2 ends in the store, so Ana keeps the turn
        match = engine.act(match, ana, { type: "move", move: 2 }, 1_000)!;
        expect(match.turn).toBe(0);
        expect(match.banks[0]).toBe(59_000);
        expect(match.deadline).toBe(60_000);
        expect(engine.act(match, ana, { type: "move", move: 0 }, 60_000)).toBeNull();
    });
});
