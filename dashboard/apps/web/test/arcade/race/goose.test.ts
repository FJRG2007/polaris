import { describe, expect, it } from "vitest";
import { goose } from "../../../../arcade/src/lib/party/race/goose";
import { withPawn } from "../../../../arcade/src/lib/party/race/track";
import { parseRaceRules } from "../../../../arcade/src/lib/party/race/rules";
import type { RaceState } from "../../../../arcade/src/lib/party/race/types";

const rules = (more: Record<string, string | boolean> = {}) => parseRaceRules("goose", more)!;

function at(first: number, second = 0): RaceState {
    const state = goose.start(2, 0);
    return { ...state, pawns: withPawn(withPawn(state.pawns, 0, 0, first), 1, 0, second) };
}

const after = (state: RaceState, faces: number[], house = rules()) =>
    goose.roll(state, faces, house);

describe("the game of the goose", () => {
    it("jumps from goose to goose and throws again", () => {
        const next = after(at(1), [4]);
        expect(next.pawns[0]).toEqual([9]);
        expect(next.turn).toBe(0);
        expect(next.events).toContain("goose");
    });

    it("wins from the last goose", () => {
        const next = after(at(55), [4]);
        expect(next.pawns[0]).toEqual([63]);
        expect(next.winner).toBe(0);
    });

    it("crosses the bridges and the dice both ways", () => {
        expect(after(at(3), [3]).pawns[0]).toEqual([12]);
        expect(after(at(10), [2]).pawns[0]).toEqual([6]);
        expect(after(at(22), [4]).pawns[0]).toEqual([53]);
        expect(after(at(51), [2]).pawns[0]).toEqual([26]);
    });

    it("loses a turn at the inn and two in prison", () => {
        const inn = after(at(17), [2]);
        expect(inn.skips).toEqual([1, 0]);
        const rival = after(inn, [3]);
        expect(rival.turn).toBe(1);
        expect(rival.skips).toEqual([0, 0]);
        expect(after(at(50), [2]).skips[0]).toBe(2);
    });

    it("holds in the well until another passes", () => {
        const down = after(at(30, 29), [1]);
        expect(down.skips[0]).toBe(3);
        const rescued = after(down, [4]);
        expect(rescued.skips[0]).toBe(0);
        expect(rescued.turn).toBe(0);
    });

    it("frees from the well even with nobody left to pass", () => {
        let state = after(at(30, 46), [1]);
        for (let throws = 0; throws < 3 && state.turn === 1; throws++) state = after(state, [1]);
        expect(state.skips[0]).toBe(0);
    });

    it("sends back from the maze, and from death where the house says so", () => {
        expect(after(at(40), [2]).pawns[0]).toEqual([30]);
        expect(after(at(56), [2]).pawns[0]).toEqual([1]);
        expect(after(at(56), [2], rules({ death: false })).pawns[0]).toEqual([58]);
    });

    it("bounces past the end, or wants the exact number", () => {
        expect(after(at(61), [4]).pawns[0]).toEqual([61]);
        expect(after(at(60), [6]).pawns[0]).toEqual([60]);
        const exact = rules({ bounce: false });
        const held = after(at(62), [4], exact);
        expect(held.pawns[0]).toEqual([62]);
        expect(held.turn).toBe(1);
        expect(after(at(62), [1], exact).winner).toBe(0);
    });

    it("drops to one die near the end", () => {
        const two = rules({ dice: "two" });
        expect(goose.diceCount(at(10), two)).toBe(2);
        expect(goose.diceCount(at(60), two)).toBe(1);
        expect(goose.diceCount(at(10), rules())).toBe(1);
    });
});
