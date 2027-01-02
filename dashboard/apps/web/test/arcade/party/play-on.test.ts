/** Playing on after a winner: places are taken, and who has one is skipped. */

import { describe, expect, it } from "vitest";
import { goose } from "../../../../arcade/src/lib/party/race/goose";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { comeIn, freshRace, passTurn } from "../../../../arcade/src/lib/party/race/track";

const race = () =>
    freshRace(
        Array.from({ length: 3 }, () => [0]),
        0
    );

describe("playing on after a winner", () => {
    it("ends at the first one in unless the house says otherwise", () => {
        expect(comeIn(race(), 1, false)).toMatchObject({ winner: 1, winners: [1] });
    });

    it("skips who is in and ends once one seat is left", () => {
        const first = comeIn(race(), 0, true);
        expect(first).toMatchObject({ winner: null, turn: 1, finished: [0] });
        expect(passTurn({ ...first, turn: 2 }).turn).toBe(1);
        expect(comeIn(first, 2, true)).toMatchObject({ winner: 0, finished: [0, 2, 1] });
    });

    it("is followed by the goose", () => {
        const rules = { ...defaultRules("goose"), finish: "ranking", players: "3" };
        const state = { ...race(), pawns: [[60], [0], [0]] };
        const next = goose.roll(state, [3], rules);
        expect(next).toMatchObject({ winner: null, turn: 1, finished: [0] });
    });
});

describe("playing on in pairs", () => {
    const six = () =>
        freshRace(
            Array.from({ length: 6 }, () => [0]),
            0
        );

    it("gives a pair one place and goes on while two pairs are left", () => {
        const first = comeIn(six(), [0, 3], true);
        expect(first).toMatchObject({ winner: null, turn: 1, finished: [0, 3] });
        expect(comeIn(first, [2, 5], true)).toMatchObject({
            winner: 0,
            winners: [0, 3],
            finished: [0, 3, 2, 5, 1, 4]
        });
    });

    it("ends with the first pair unless the house plays on", () => {
        expect(comeIn(six(), [1, 4], false)).toMatchObject({ winner: 1, winners: [1, 4] });
    });
});
