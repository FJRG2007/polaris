/** Dominoes' rules: what fits, passing, locking and counting. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { seeded } from "../../../../arcade/src/lib/party/puzzle/seeded";
import { snake } from "../../../../arcade/src/lib/party/dominoes/layout";
import * as dominoes from "../../../../arcade/src/lib/party/dominoes/rules";
import { defaultRules, parseRules } from "../../../../arcade/src/lib/party/house-rules";

const { TILES, lay, playsFor, ends } = dominoes;
const rules = defaultRules("dominoes");
const tile = (low: number, high: number) =>
    TILES.findIndex(([a, b]) => a === low && b === high);
const hand = (...tiles: [number, number][]) => tiles.map(([a, b]) => tile(a, b));

/** A round under way, the first seat to move. */
function table(
    chain: readonly (readonly [number, number])[],
    hands: number[][],
    extra: Partial<dominoes.DominoesState> = {}
): dominoes.DominoesState {
    return {
        ...dominoes.startDominoes(rules, hands.length),
        chain: chain.map(([a, b]) => ({ tile: tile(Math.min(a, b), Math.max(a, b)), a, b })),
        hands,
        stock: [],
        opener: null,
        turn: 0,
        points: Array<number>(extra.teams ? 2 : hands.length).fill(0),
        ...extra
    };
}

const play = (state: dominoes.DominoesState, at: number, end: dominoes.End, given = rules) =>
    dominoes.actDominoes(state, state.turn, { do: "play", tile: at, end }, given);

describe("the set and the deal", () => {
    it("has 28 different tiles and deals seven a seat", () => {
        expect(new Set(TILES.map((each) => each.join("-"))).size).toBe(28);
        const dealt = dominoes.startDominoes(rules, 3);
        expect(dealt.hands.map((each) => each.length)).toEqual([7, 7, 7]);
        expect(new Set([...dealt.hands.flat(), ...dealt.stock]).size).toBe(28);
    });

    it("opens a set with the highest double", () => {
        const dealt = dominoes.startDominoes(rules, 4);
        expect(dealt.opener).toBe(tile(6, 6));
        expect(dealt.hands[dealt.turn]).toContain(tile(6, 6));
        const other = dealt.hands[dealt.turn]!.find((each) => each !== dealt.opener)!;
        expect(play(dealt, other, "right")).toBeNull();
    });
});

describe("laying", () => {
    it("turns a tile to match either end", () => {
        const chain = lay(lay([], tile(2, 6), "right"), tile(3, 6), "right");
        expect(ends(chain)).toEqual([2, 3]);
        expect(ends(lay(chain, tile(2, 5), "left"))).toEqual([5, 3]);
        expect(playsFor(chain, hand([2, 3], [4, 4]))).toEqual([
            { tile: tile(2, 3), end: "left" },
            { tile: tile(2, 3), end: "right" }
        ]);
    });

    it("refuses what does not fit, out of turn or not held", () => {
        const state = table([[4, 6]], [hand([2, 6], [1, 1]), hand([4, 5], [0, 0])]);
        expect(play(state, tile(1, 1), "right")).toBeNull();
        expect(play(state, tile(2, 6), "left")).toBeNull();
        expect(play(state, tile(4, 5), "left")).toBeNull();
        expect(dominoes.actDominoes(state, 1, { do: "pass" }, rules)).toBeNull();
        expect(play(state, tile(2, 6), "right")!.turn).toBe(1);
    });

    it("lets a seat pass only with nothing to lay or draw", () => {
        const state = table([[6, 6]], [hand([1, 2]), hand([5, 6])]);
        expect(dominoes.actDominoes(state, 0, { do: "pass" }, rules)!.passed).toEqual([0]);
        const drawing = parseRules("dominoes", { mode: "draw" })!;
        const stocked = { ...state, stock: hand([3, 6]) };
        expect(dominoes.actDominoes(stocked, 0, { do: "pass" }, drawing)).toBeNull();
        const drawn = dominoes.actDominoes(stocked, 0, { do: "draw" }, drawing)!;
        expect(drawn.turn).toBe(0);
        expect(drawn.hands[0]).toContain(tile(3, 6));
        expect(dominoes.actDominoes(state, 0, { do: "draw" }, rules)).toBeNull();
    });
});

describe("counting", () => {
    it("gives whoever goes out the pips left", () => {
        const state = table([[4, 6]], [hand([2, 6]), hand([4, 5], [1, 1])]);
        const out = play(state, tile(2, 6), "right")!;
        expect(out.result).toEqual({ by: "out", seats: [0], points: 11 });
        expect(out.step).toBe("scored");
        expect(out.winners).toBeNull();
        const next = dominoes.actDominoes(out, 1, { do: "next" }, rules)!;
        expect(next.round).toBe(2);
        expect(next.turn).toBe(0);
        expect(next.points).toEqual([11, 0]);
    });

    it("locks when nobody can follow, the lowest pips taking the others'", () => {
        const state = table([[2, 3]], [hand([1, 3], [0, 0]), hand([4, 5])]);
        const locked = play(state, tile(1, 3), "right")!;
        expect(locked.result).toEqual({ by: "locked", seats: [0], points: 9 });
        expect(locked.points).toEqual([9, 0]);
    });

    it("scores nothing for a locked round that is tied", () => {
        const state = table([[2, 3]], [hand([1, 3], [4, 5]), hand([3, 6])]);
        const locked = play(state, tile(1, 3), "right")!;
        expect(locked.result).toEqual({ by: "locked", seats: [], points: 0 });
        expect(locked.points).toEqual([0, 0]);
    });

    it("scores pairs together and ends the set at the goal", () => {
        const given = parseRules("dominoes", { players: "4", teams: true, target: "50" })!;
        const hands = [hand([2, 6]), hand([6, 6], [5, 5]), hand([3, 3]), hand([4, 4], [5, 6])];
        const state = table([[4, 6]], hands, { teams: true, points: [30, 0] });
        const done = play({ ...state, points: [30, 0] }, tile(2, 6), "right", given)!;
        // The partner's tiles are not counted for their own side
        expect(done.result).toEqual({ by: "out", seats: [0, 2], points: 41 });
        expect(done.points).toEqual([71, 0]);
        expect(done.winners).toEqual([0, 2]);
    });
});

describe("the computer", () => {
    it("only ever makes a legal move, to the end of many sets", () => {
        const random = seeded("bots");
        for (let round = 0; round < 150; round++) {
            const given = parseRules("dominoes", {
                players: String(2 + (round % 3)),
                mode: round % 2 ? "draw" : "block",
                teams: round % 3 === 2,
                target: "50"
            })!;
            let state = dominoes.startDominoes(given, Number(given.players));
            for (let turns = 0; !state.winners && turns < 2000; turns++) {
                const action =
                    state.step === "scored"
                        ? ({ do: "next" } as const)
                        : dominoes.dominoBot(
                              state,
                              state.turn,
                              given,
                              turns % 2 ? "hard" : "easy",
                              random
                          )!;
                const next = dominoes.actDominoes(state, state.turn, action, given);
                expect(next).not.toBeNull();
                state = next!;
                expect(
                    state.hands.flat().length + state.stock.length + state.chain.length
                ).toBe(28);
            }
            expect(state.winners).not.toBeNull();
        }
    });
});

describe("in a match", () => {
    it("starts when full, shows each seat only its own tiles and checks the turn", () => {
        let match = engine.createMatch("dominoes");
        match = engine.joinMatch(match, { id: "a", name: "Ana" })!;
        match = engine.joinMatch(match, { id: "b", name: "Bea" })!;
        expect(match.phase).toBe("playing");
        const view = engine.viewFor(match, { host: false, playerId: "a" }, 0).dominoes!;
        expect(view.hand).toEqual(match.dominoes!.hands[0]);
        expect(view).not.toHaveProperty("hands");
        expect(view).not.toHaveProperty("stock");
        expect(view.shown).toBeNull();
        const screen = engine.viewFor(match, { host: true, playerId: null }, 0).dominoes!;
        expect(screen.hand).toEqual([]);
        const waiting = match.dominoes!.turn === 0 ? "b" : "a";
        expect(
            engine.act(match, { host: false, playerId: waiting }, { type: "domino", do: "pass" }, 0)
        ).toBeNull();
    });

    it("bounds what a move may carry", () => {
        const parse = (move: object) => actionSchema.safeParse({ type: "domino", ...move }).success;
        expect(parse({ do: "play", tile: 27, end: "left" })).toBe(true);
        expect(parse({ do: "play", tile: 28, end: "left" })).toBe(false);
        expect(parse({ do: "play", tile: 1, end: "middle" })).toBe(false);
    });
});

describe("the snake", () => {
    it("keeps a whole set on the table without tiles over each other", () => {
        const chain = TILES.map(([a, b], at) => ({ tile: at, a, b }));
        for (const columns of [8, 18]) {
            const laid = snake(chain, columns);
            const cells = new Set<string>();
            for (const each of laid.tiles) {
                expect(each.x).toBeGreaterThanOrEqual(0);
                expect(each.x + each.width).toBeLessThanOrEqual(columns);
                for (let x = each.x; x < each.x + each.width; x++)
                    for (let y = each.y; y < each.y + each.height; y++) cells.add(`${x},${y}`);
            }
            expect(cells.size).toBe(chain.length * 2);
        }
    });
});
