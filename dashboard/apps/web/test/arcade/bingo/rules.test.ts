/** Bingo's rules: the cards dealt, the balls, and what a claim is worth. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as bingo from "../../../../arcade/src/lib/party/bingo/rules";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { seeded } from "../../../../arcade/src/lib/party/puzzle/seeded";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { defaultRules, parseRules } from "../../../../arcade/src/lib/party/house-rules";

const rules = defaultRules("bingo");
const random = seeded("cards");

const CARD = [
    [7, 0, 23, 0, 41, 0, 62, 0, 85],
    [0, 14, 0, 36, 0, 55, 0, 71, 88],
    [9, 0, 28, 0, 47, 0, 68, 79, 0]
].flat();
const TOP = [7, 23, 41, 62, 85];
const MIDDLE = [14, 36, 55, 71, 88];
const BOTTOM = [9, 28, 47, 68, 79];

/** A game calling, one seat holding `CARD`, with those balls out. */
function calling(balls: readonly number[], extra: Partial<bingo.BingoState> = {}) {
    return {
        ...bingo.startBingo(rules, 2),
        step: "calling" as const,
        order: balls,
        count: balls.length,
        cards: [[CARD], [CARD]],
        ...extra
    };
}

const claim = (state: bingo.BingoState, seat = 0, given = rules) =>
    bingo.actBingo(state, seat, false, { do: "claim", card: 0 }, given, 0);

describe("cards", () => {
    it("deals 90 ball cards of five numbers a row, sorted in their columns", () => {
        for (let round = 0; round < 500; round++) {
            const card = bingo.makeCard("90", random);
            const numbers = card.filter(Boolean);
            expect(card).toHaveLength(27);
            expect(new Set(numbers).size).toBe(15);
            for (const row of [0, 9, 18])
                expect(card.slice(row, row + 9).filter(Boolean)).toHaveLength(5);
            for (let column = 0; column < 9; column++) {
                const held = [card[column]!, card[column + 9]!, card[column + 18]!].filter(Boolean);
                expect(held.length).toBeGreaterThan(0);
                expect([...held].sort((a, b) => a - b)).toEqual(held);
                for (const number of held)
                    expect(Math.min(8, Math.floor(number / 10))).toBe(column);
            }
        }
    });

    it("deals 75 ball cards with a free center and each column in its range", () => {
        for (let round = 0; round < 100; round++) {
            const card = bingo.makeCard("75", random);
            expect(card).toHaveLength(25);
            expect(card[12]).toBe(0);
            expect(new Set(card.filter(Boolean)).size).toBe(24);
            card.forEach((number, cell) => {
                if (number) expect(Math.floor((number - 1) / 15)).toBe(cell % 5);
            });
        }
    });

    it("lets a player take one to four cards, only before the first ball", () => {
        const state = bingo.startBingo(rules, 1);
        const four = bingo.actBingo(state, 0, false, { do: "cards", count: 4 }, rules, 0)!;
        expect(four.cards[0]).toHaveLength(4);
        expect(bingo.actBingo(state, 0, false, { do: "cards", count: 5 }, rules, 0)).toBeNull();
        const begun = bingo.actBingo(four, 0, true, { do: "begin" }, rules, 0)!;
        expect(bingo.actBingo(begun, 0, false, { do: "cards" }, rules, 0)).toBeNull();
    });
});

describe("the balls", () => {
    it("draws every ball once, and shows none before it is out", () => {
        for (const variant of ["90", "75"] as const) {
            const given = parseRules("bingo", { variant })!;
            let state = bingo.actBingo(
                bingo.startBingo(given, 1),
                0,
                true,
                { do: "begin" },
                given,
                0
            )!;
            const balls = Number(variant);
            expect(new Set(state.order).size).toBe(balls);
            expect(bingo.bingoView(state, given).drawn).toEqual([]);
            expect(bingo.bingoView(state, given)).not.toHaveProperty("order");
            expect(bingo.expireBingo(state, given, 0)).toBeNull();
            for (let count = 1; count <= 3; count++) {
                state = bingo.expireBingo(state, given, state.due!)!;
                expect(bingo.bingoView(state, given).drawn).toEqual(state.order.slice(0, count));
            }
        }
    });

    it("gives the prizes to who holds them once nobody claimed after the last ball", () => {
        const all = Array.from({ length: 90 }, (_, index) => index + 1);
        let state: bingo.BingoState = calling(all, { due: 0 });
        while (state.step !== "done") state = bingo.expireBingo(state, rules, state.due!)!;
        expect(state.prizes.map((won) => won.prize)).toEqual(["line", "two", "house"]);
        expect(state.winners).toEqual([0]);
    });
});

describe("claims", () => {
    it("takes a true line, two lines and the full house in turn", () => {
        const line = claim(calling(TOP))!;
        expect(line.prizes).toEqual([{ prize: "line", seat: 0, at: 5 }]);
        expect(line.winners).toBeNull();
        const two = claim({ ...line, order: [...TOP, ...MIDDLE], count: 10 }, 1)!;
        expect(two.prizes.at(-1)).toMatchObject({ prize: "two", seat: 1 });
        const house = claim({ ...two, order: [...TOP, ...MIDDLE, ...BOTTOM], count: 15 })!;
        expect(house.winners).toEqual([0]);
        expect(house.step).toBe("done");
    });

    it("rejects a false claim whatever was marked, and fines it where played", () => {
        const state = calling(TOP.slice(0, 4), { marks: [TOP, []] });
        const refused = claim(state)!;
        expect(refused.prizes).toEqual([]);
        expect(refused.falseSeat).toBe(0);
        expect(refused.frozen[0]).toBe(0);
        const fined = claim(state, 0, parseRules("bingo", { penalty: true })!)!;
        expect(fined.frozen[0]).toBe(4 + bingo.PENALTY_BALLS);
        expect(claim({ ...fined, order: TOP, count: 5 }, 0)).toBeNull();
    });

    it("checks the 75 ball patterns", () => {
        const card = bingo.makeCard("75", random);
        const out = (cells: readonly number[]) => new Set(cells.map((cell) => card[cell]!));
        const wins = (pattern: string, cells: readonly number[]) =>
            bingo.hasPrize(card, out(cells), "pattern", parseRules("bingo", { variant: "75", pattern })!);
        expect(wins("corners", [0, 4, 20, 24])).toBe(true);
        expect(wins("corners", [0, 4, 20])).toBe(false);
        expect(wins("line", [10, 11, 13, 14])).toBe(true);
        expect(wins("cross", [0, 6, 18, 24, 4, 8, 16, 20])).toBe(true);
        expect(wins("frame", [0, 1, 2, 3, 4])).toBe(false);
    });
});

describe("in a match", () => {
    const seated = () => {
        let match = engine.createMatch("bingo");
        match = engine.joinMatch(match, { id: "a", name: "Ana" })!;
        match = engine.joinMatch(match, { id: "b", name: "Bea", computer: true })!;
        return engine.act(match, { host: true, playerId: "a" }, { type: "start" }, 0)!;
    };

    it("is started short of full, called by the host and drawn by the clock", () => {
        const dealt = seated();
        const begin = { type: "bingo", do: "begin" } as const;
        expect(engine.act(dealt, { host: false, playerId: "a" }, begin, 0)).toBeNull();
        const begun = engine.act(dealt, { host: true, playerId: "a" }, begin, 0)!;
        expect(engine.tick(begun, begun.deadline! - 1)).toBeNull();
        expect(engine.tick(begun, begun.deadline!)!.bingo!.count).toBe(1);
    });

    it("refuses another seat's cards, and lets the computer claim only what is true", () => {
        const dealt = seated();
        const match = { ...dealt, bingo: calling(TOP.slice(0, 4)) };
        expect(computerAction(match, 1, "hard")).toBeNull();
        const mine = { type: "bingo", do: "claim", card: 0, seat: 1 } as const;
        const taken = engine.act(match, { host: false, playerId: "a" }, mine, 0)!;
        expect(taken.bingo!.falseSeat).toBe(0);
        expect(computerAction({ ...match, bingo: calling(TOP) }, 1, "easy")).toEqual({
            type: "bingo",
            do: "claim",
            card: 0
        });
    });

    it("bounds what a move may carry", () => {
        const parse = (move: object) => actionSchema.safeParse({ type: "bingo", ...move }).success;
        expect(parse({ do: "mark", number: 90 })).toBe(true);
        expect(parse({ do: "mark", number: 91 })).toBe(false);
        expect(parse({ do: "cards", count: 5 })).toBe(false);
        expect(parse({ do: "claim", card: 4 })).toBe(false);
        expect(parse({ do: "claim", extra: 1 })).toBe(false);
    });
});
