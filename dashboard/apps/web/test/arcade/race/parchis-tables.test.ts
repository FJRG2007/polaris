import { describe, expect, it } from "vitest";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { HOME, withPawn } from "../../../../arcade/src/lib/party/race/track";
import { playRace, throwDice } from "../../../../arcade/src/lib/party/race/rules";
import { encodeMove, type RaceState } from "../../../../arcade/src/lib/party/race/types";
import { armsFor, boardOf, parchis, ringSquare } from "../../../../arcade/src/lib/party/race/parchis";

const rules = (players: number, more: Record<string, string | boolean> = {}) =>
    parseRules("parchis", { players: String(players), ...more })!;

/** A table with some seats' pawns already placed, the rest at home. */
function table(seats: number, placed: Record<number, number[]>, house = rules(seats)): RaceState {
    let state = parchis.start(seats, 0, house);
    for (const [seat, own] of Object.entries(placed))
        for (const [pawn, at] of own.entries())
            state = { ...state, pawns: withPawn(state.pawns, Number(seat), pawn, at) };
    return state;
}

/** The same throws every run. */
function seeded(seed: number) {
    let value = seed;
    return () => (value = (value * 48271) % 2147483647) / 2147483647;
}

function playOut(seats: number, house = rules(seats)) {
    const random = seeded(seats * 101);
    let state = parchis.start(seats, 0, house);
    for (let step = 0; step < 60_000 && state.winner === null; step++)
        state =
            state.step === "roll"
                ? throwDice("parchis", state, house, random)!
                : playRace("parchis", state, house, parchis.bot(state, house, "hard", random))!;
    return state;
}

describe.each([
    [6, 102],
    [8, 136]
])("a table of %i", (seats, ring) => {
    const board = boardOf(seats);

    it("has an arm of seventeen squares for each color", () => {
        expect(armsFor(seats)).toBe(seats);
        expect(board).toMatchObject({ ring, lastRing: ring - 5, goal: ring + 3 });
        expect(board.safe.size).toBe(seats * 3);
        for (let seat = 0; seat < seats; seat++) {
            expect(ringSquare(seats, seat, 0)).toBe(seat * 17 + 5);
            expect(board.safe.has(seat * 17 + 5)).toBe(true);
        }
    });

    it("moves and captures across the arms, and not on a safe square", () => {
        // The second seat's progress on a ring square
        const second = (square: number) => (square - 22 + ring) % ring;
        const house = rules(seats);
        const hit = parchis.roll(table(seats, { 0: [3], 1: [second(10)] }), [2], house);
        const after = parchis.apply(hit, encodeMove(0, 2), house);
        expect(after.pawns[1]![0]).toBe(HOME);
        expect(after.bonus).toEqual([20]);
        const shared = parchis.roll(table(seats, { 0: [4], 1: [second(12)] }), [3], house);
        expect(parchis.apply(shared, encodeMove(0, 3), house).pawns[1]![0]).toBe(second(12));
    });

    it("goes up its own stretch and takes the exact number home", () => {
        const { goal } = board;
        const house = rules(seats);
        const last = table(seats, { 0: [goal - 3, goal, goal, goal] });
        expect(parchis.apply(parchis.roll(last, [3], house), encodeMove(0, 3), house).winner).toBe(0);
        const past = parchis.roll(table(seats, { 0: [goal - 3] }), [4], house);
        expect(parchis.moves(past, house)).toEqual([]);
    });

    it("is played to the end by computers", () => {
        expect(playOut(seats).winner).not.toBeNull();
    });
});

describe("the other tables and house rules", () => {
    it("seats five and seven on the next board up", () => {
        expect([armsFor(2), armsFor(5), armsFor(7)]).toEqual([4, 6, 8]);
    });

    it.each([1, 2, 4])("starts with %i pawns out, and can be finished", (out) => {
        const house = rules(4, { startOut: String(out) });
        const state = parchis.start(4, 0, house);
        expect(state.pawns[2]!.filter((at) => at === 0)).toHaveLength(out);
        expect(state.pawns[2]!.filter((at) => at === HOME)).toHaveLength(4 - out);
        expect(playOut(4, house).winner).not.toBeNull();
    });

    it("keeps every pawn home by default", () => {
        expect(parchis.start(4, 0, rules(4)).pawns[0]).toEqual([HOME, HOME, HOME, HOME]);
    });

    it("splits a capture's twenty where the house says so", () => {
        const house = rules(4, { splitBonus: true });
        const state = { ...table(4, { 0: [10, 30] }, house), step: "move" as const, bonus: [20] };
        const half = parchis.apply(state, encodeMove(0, 10), house);
        expect(half.bonus).toEqual([10]);
        expect(parchis.moves(half, house)).toEqual([encodeMove(0, 10), encodeMove(1, 10)]);
        expect(parchis.moves(state, rules(4))).not.toContain(encodeMove(0, 10));
    });

    it("lets an exit capture a single rival where the house says so", () => {
        const house = rules(2, { captureAtExit: true });
        const state = parchis.roll(table(2, { 1: [34] }, house), [5], house);
        expect(parchis.apply(state, encodeMove(0, 5), house).pawns[1]![0]).toBe(HOME);
        const standard = parchis.roll(table(2, { 1: [34] }), [5], rules(2));
        expect(parchis.apply(standard, encodeMove(0, 5), rules(2)).pawns[1]![0]).toBe(34);
    });

    it("makes a double open the barrier where the house says so", () => {
        const house = rules(2, { dice: "two", doublesOpen: true });
        const state = parchis.roll(table(2, { 0: [10, 10, 30] }, house), [2, 2], house);
        expect(parchis.moves(state, house)).toEqual([encodeMove(0, 2), encodeMove(1, 2)]);
    });

    it("counts twelve for a six with every pawn out, where the house says so", () => {
        const house = rules(2, { allOutSix: "twelve" });
        const state = parchis.roll(table(2, { 0: [1, 2, 3, 4] }, house), [6], house);
        expect(state.pending).toEqual([12]);
    });

    it("lets a finished player move the partner's pawns, and the pair win", () => {
        const house = rules(4, { teams: true });
        const home = [71, 71, 71, 71];
        const state = parchis.roll(table(4, { 0: home, 2: [68, 71, 71, 71] }, house), [3], house);
        expect(parchis.moves(state, house)).toEqual([encodeMove(0, 3)]);
        const won = parchis.apply(state, encodeMove(0, 3), house);
        expect(won.pawns[2]).toEqual(home);
        expect(won.winners).toEqual([0, 2]);
        expect(playOut(4, house).winners).toHaveLength(2);
    });
});
