/** Five dice: every box of both sheets, the bonuses, the turn and the computer. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { seeded } from "../../../../arcade/src/lib/party/puzzle/seeded";
import * as rules from "../../../../arcade/src/lib/party/dice-sheet/rules";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";

const classic = defaultRules("sheet");
const generala = { ...classic, scoring: "generala" };
const score = (
    category: rules.Category,
    dice: number[],
    set = classic,
    served = false,
    held: number | null = null
) => rules.pointsFor(category, dice, set, served, held);

describe("classic scoring", () => {
    it("adds the faces of the upper boxes", () => {
        const names = ["ones", "twos", "threes", "fours", "fives", "sixes"] as const;
        names.forEach((name, index) => {
            const face = index + 1;
            expect(score(name, [face, face, face, (face % 6) + 1, (face % 6) + 1])).toBe(face * 3);
        });
    });

    it("scores the combinations, and zero where they are missed", () => {
        expect(score("threeKind", [4, 4, 4, 1, 2])).toBe(15);
        expect(score("threeKind", [4, 4, 3, 1, 2])).toBe(0);
        expect(score("fourKind", [6, 6, 6, 6, 2])).toBe(26);
        expect(score("fourKind", [6, 6, 6, 2, 2])).toBe(0);
        expect(score("fullHouse", [2, 2, 5, 5, 5])).toBe(25);
        expect(score("fullHouse", [5, 5, 5, 5, 5])).toBe(0);
        expect(score("smallStraight", [1, 2, 3, 4, 4])).toBe(30);
        expect(score("smallStraight", [1, 2, 3, 5, 6])).toBe(0);
        expect(score("largeStraight", [2, 3, 4, 5, 6])).toBe(40);
        expect(score("largeStraight", [1, 2, 3, 4, 6])).toBe(0);
        expect(score("five", [3, 3, 3, 3, 3])).toBe(50);
        expect(score("five", [3, 3, 3, 3, 2])).toBe(0);
        expect(score("chance", [6, 5, 1, 2, 3])).toBe(17);
    });

    it("pays the upper bonus from 63, unless the house turned it off", () => {
        const sheet = [3, 6, 9, 12, 15, 18, ...new Array<null>(7).fill(null)];
        expect(rules.bonusOf(sheet, classic)).toBe(35);
        expect(rules.totalOf(sheet, classic)).toBe(98);
        expect(rules.bonusOf(sheet, { ...classic, upperBonus: false })).toBe(0);
        expect(rules.bonusOf([2, ...sheet.slice(1)], classic)).toBe(0);
    });
});

describe("generala scoring", () => {
    it("scores escalera, full, poker and generala, more when served", () => {
        for (const straight of [
            [1, 2, 3, 4, 5],
            [2, 3, 4, 5, 6],
            [3, 4, 5, 6, 1]
        ]) {
            expect(score("straight", straight, generala)).toBe(20);
            expect(score("straight", straight, generala, true)).toBe(25);
        }
        expect(score("straight", [1, 2, 3, 4, 6], generala)).toBe(0);
        expect(score("full", [3, 3, 2, 2, 2], generala)).toBe(30);
        expect(score("full", [3, 3, 2, 2, 2], generala, true)).toBe(35);
        expect(score("poker", [4, 4, 4, 4, 1], generala)).toBe(40);
        expect(score("poker", [4, 4, 4, 4, 1], generala, true)).toBe(45);
        expect(score("generala", [4, 4, 4, 4, 4], generala)).toBe(50);
        expect(score("generala", [4, 4, 4, 4, 4], generala, true)).toBe(55);
        expect(score("poker", [1, 1, 1, 1, 1], { ...generala, served: false }, true)).toBe(40);
    });

    it("counts a double generala only after a first one, and drops the box when off", () => {
        const five = [2, 2, 2, 2, 2];
        expect(score("double", five, generala, false, null)).toBe(0);
        expect(score("double", five, generala, false, 0)).toBe(0);
        expect(score("double", five, generala, false, 50)).toBe(100);
        expect(score("double", five, generala, true, 55)).toBe(105);
        expect(rules.categories(generala)).toContain("double");
        expect(rules.categories({ ...generala, double: false })).not.toContain("double");
        expect(rules.categories(generala)).toHaveLength(11);
    });
});

describe("a turn", () => {
    const start = rules.startSheet(classic, 2, 0);
    const random = seeded("turn");

    it("allows three throws, keeping what is held", () => {
        let state = rules.sheetAct(start, 0, { do: "roll" }, classic, random)!;
        const first = state.dice;
        state = rules.sheetAct(state, 0, { do: "roll", hold: 0b00011 }, classic, random)!;
        expect(state.dice.slice(0, 2)).toEqual(first.slice(0, 2));
        expect(rules.sheetAct(state, 0, { do: "roll", hold: 31 }, classic, random)).toBeNull();
        state = rules.sheetAct(state, 0, { do: "roll" }, classic, random)!;
        expect(rules.sheetAct(state, 0, { do: "roll" }, classic, random)).toBeNull();
    });

    it("refuses another seat, a box before a throw and a filled box", () => {
        expect(rules.sheetAct(start, 1, { do: "roll" }, classic, random)).toBeNull();
        expect(rules.sheetAct(start, 0, { do: "score", category: 0 }, classic, random)).toBeNull();
        let state = rules.sheetAct(start, 0, { do: "roll" }, classic, random)!;
        state = rules.sheetAct(state, 0, { do: "score", category: 12 }, classic, random)!;
        expect(state.turn).toBe(1);
        state = rules.sheetAct(state, 1, { do: "roll" }, classic, random)!;
        state = rules.sheetAct(state, 1, { do: "score", category: 0 }, classic, random)!;
        state = rules.sheetAct(state, 0, { do: "roll" }, classic, random)!;
        expect(
            rules.sheetAct(state, 0, { do: "score", category: 12 }, classic, random)
        ).toBeNull();
    });

    it("validates the action's shape", () => {
        expect(actionSchema.safeParse({ type: "sheet", do: "roll", hold: 32 }).success).toBe(false);
        expect(actionSchema.safeParse({ type: "sheet", do: "cheat" }).success).toBe(false);
        expect(
            actionSchema.safeParse({ type: "sheet", do: "roll", dice: [6, 6] }).success
        ).toBe(false);
    });
});

describe("the computer", () => {
    it("always plays a legal move to the end of many games", () => {
        for (let game = 0; game < 24; game++) {
            const random = seeded(`sheet-${game}`);
            const players = 1 + (game % 6);
            const set = {
                ...classic,
                players,
                scoring: game % 2 ? "generala" : "classic"
            };
            const level = game % 4 < 2 ? "easy" : "hard";
            let match = engine.createMatch("sheet", { rules: set });
            for (let seat = 0; seat < players; seat++)
                match = engine.joinMatch(match, {
                    id: String(seat),
                    name: `Bot ${seat}`,
                    computer: true
                })!;
            let steps = 0;
            while (match.phase !== "over") {
                const seat = match.sheet!.turn;
                const action = computerAction(match, seat, level)!;
                expect(actionSchema.safeParse(action).success).toBe(true);
                const next = engine.act(
                    match,
                    { host: false, playerId: String(seat) },
                    action,
                    0,
                    random
                );
                expect(next, JSON.stringify(action)).not.toBeNull();
                match = next!;
                expect(++steps).toBeLessThan(400);
            }
            expect(match.sheet!.winners!.length).toBeGreaterThan(0);
        }
    }, 120_000);
});
