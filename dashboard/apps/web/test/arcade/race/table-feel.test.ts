/** Pawns sharing a square, and the barrier they make. */

import { describe, expect, it } from "vitest";
import { parchis } from "../../../../arcade/src/lib/party/race/parchis";
import { freshRace } from "../../../../arcade/src/lib/party/race/track";
import { encodeMove } from "../../../../arcade/src/lib/party/race/types";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import { spread } from "../../../../arcade/src/screens/kit/race/track-board";

const pawn = (seat: number, over: { moving?: boolean; angle?: number } = {}) => ({
    seat,
    pawn: 0,
    color: seat,
    progress: 0,
    x: 100,
    y: 100,
    ...over
});

describe("two pawns on a square", () => {
    it("sit along the square, whichever way it runs", () => {
        const [first, second] = spread({ pawnSize: 40 }, [
            pawn(0, { angle: Math.PI / 2 }),
            pawn(1, { angle: Math.PI / 2 })
        ]);
        expect(first!.x).toBeCloseTo(100);
        expect(second!.y - first!.y).toBeCloseTo(28);
    });

    it("are not pushed aside by one passing through", () => {
        const [resting] = spread({ pawnSize: 40 }, [pawn(0), pawn(1, { moving: true })]);
        expect(resting).toMatchObject({ x: 100, y: 100 });
    });

    it("are announced as a barrier", () => {
        const rules = defaultRules("parchis");
        const state = {
            ...freshRace(
                [
                    [10, 7, -1, -1],
                    [-1, -1, -1, -1]
                ],
                0
            ),
            step: "move" as const,
            dice: [3],
            pending: [3]
        };
        expect(parchis.apply(state, encodeMove(1, 3), rules).events).toContain("barrier");
    });
});
