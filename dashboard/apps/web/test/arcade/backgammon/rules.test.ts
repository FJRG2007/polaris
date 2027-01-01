/** Backgammon: the rules of movement, the cube, the scoring and a computer that
 *  only ever plays what they allow. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { seeded } from "../../../../arcade/src/lib/party/puzzle/seeded";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import * as rules from "../../../../arcade/src/lib/party/backgammon/rules";
import { botMove } from "../../../../arcade/src/lib/party/backgammon/computer";

type Held = Readonly<Record<number, number>>;

/** A side with its checkers on the points given, the rest borne off. */
const side = (held: Held) => Array.from({ length: 25 }, (_, at) => held[at] ?? 0);

const table = (
    mine: Held,
    theirs: Held,
    more: Partial<rules.BackgammonState> = {}
): rules.BackgammonState => ({
    ...rules.startBackgammon(parseRules("backgammon", { points: "5" })!, seeded("s")),
    sides: [side(mine), side(theirs)],
    turn: 0,
    actor: 0,
    step: "move",
    ...more
});

const dice = (...left: number[]) => ({ left, dice: left.slice(0, 2) });
const sorted = (moves: readonly rules.Move[]) =>
    moves.map((move) => `${move.from}/${move.die}`).sort();
/** The die showing `face`, as the random source gives it. */
const faces = (...values: number[]) => {
    let at = 0;
    return () => (values[at++]! - 0.5) / 6;
};

describe("moving", () => {
    it("starts with fifteen a side, 167 pips and different opening dice", () => {
        for (const seed of ["a", "b", "c", "d"]) {
            const state = rules.startBackgammon(parseRules("backgammon", {})!, seeded(seed));
            for (const each of state.sides) {
                expect(rules.borneOff(each)).toBe(0);
                expect(rules.pipCount(each)).toBe(167);
            }
            expect(state.dice[0]).not.toBe(state.dice[1]);
            expect(state.turn).toBe(state.dice[0]! > state.dice[1]! ? 0 : 1);
            expect(rules.movesOf(state).length).toBeGreaterThan(0);
        }
    });

    it("is stopped by two rivals and sends a lone one to the bar", () => {
        // The rival's point 23-i is this side's point i
        const state = table({ 10: 1 }, { [23 - 7]: 2, [23 - 8]: 1 }, dice(3, 2));
        expect(rules.playMove(state, 0, { from: 10, die: 3 })).toBeNull();
        const next = rules.playMove(state, 0, { from: 10, die: 2 })!;
        expect(next.event).toBe("hit");
        expect(next.sides[1][23 - 8]).toBe(0);
        expect(next.sides[1][rules.BAR]).toBe(1);
    });

    it("brings the bar in before anything else, or passes", () => {
        const state = table({ [rules.BAR]: 1, 12: 2 }, { 0: 2 }, dice(1, 3));
        // The rival's point 0 is this side's 23, where a 1 would enter
        expect(sorted(rules.movesOf(state))).toEqual(["24/3"]);
        const shut = table({ [rules.BAR]: 1 }, { 0: 2, 1: 2 }, { step: "roll", left: [] });
        const next = rules.roll(shut, 0, faces(1, 2))!;
        expect(next.event).toBe("blocked");
        expect(next.turn).toBe(1);
        expect(next.step).toBe("roll");
    });

    it("bears off only with everyone home, a larger die taking the furthest", () => {
        const away = table({ 6: 1, 2: 1 }, { 0: 2 }, dice(3, 1));
        expect(sorted(rules.movesOf(away))).not.toContain("2/3");
        const home = table({ 4: 1, 2: 1 }, { 0: 2 }, dice(6, 1));
        expect(sorted(rules.movesOf(home))).toContain("4/6");
        expect(sorted(rules.movesOf(home))).not.toContain("2/6");
        const exact = table({ 4: 1, 2: 1 }, { 0: 2 }, dice(3, 1));
        expect(sorted(rules.movesOf(exact))).toContain("2/3");
    });

    it("must use both dice when it can", () => {
        // 10 to 4 by the 6 would leave the 5 unplayable
        const state = table({ 10: 1, 23: 1 }, { [23 - 18]: 2 }, dice(6, 5));
        expect(sorted(rules.movesOf(state))).toEqual(["10/5", "23/6"]);
        const legal = rules.movesOf(state);
        expect(legal.length).toBeGreaterThan(0);
        for (const move of legal) {
            const next = rules.playMove(state, 0, move)!;
            expect(next.turn).toBe(0);
            expect(rules.movesOf(next).length).toBeGreaterThan(0);
        }
    });

    it("must use the larger die when only one can be played", () => {
        // Either die moves, neither pair of them does
        const state = table({ 12: 1 }, { [23 - 3]: 2 }, dice(5, 4));
        expect(sorted(rules.movesOf(state))).toEqual(["12/5"]);
    });

    it("plays a double four times", () => {
        let state = table({ 23: 2 }, { 0: 2 }, { step: "roll", left: [] });
        state = rules.roll(state, 0, faces(2, 2))!;
        expect(state.left).toEqual([2, 2, 2, 2]);
        for (let move = 0; move < 4; move++) {
            expect(state.turn).toBe(0);
            state = rules.playMove(state, 0, rules.movesOf(state)[0]!)!;
        }
        expect(state.turn).toBe(1);
        expect(rules.pipCount(state.sides[0])).toBe(48 - 8);
    });
});

describe("the cube and the score", () => {
    const rolling = (more: Partial<rules.BackgammonState> = {}) =>
        table({ 2: 2 }, { 2: 2 }, { step: "roll", left: [], ...more });

    it("doubles, is taken, and passes to the taker", () => {
        const offered = rules.playCube(rolling(), 0, "double")!;
        expect(offered.step).toBe("double");
        expect(rules.dueSide(offered)).toBe(1);
        expect(rules.roll(offered, 0, faces(1, 2))).toBeNull();
        expect(rules.playCube(offered, 0, "take")).toBeNull();
        const taken = rules.playCube(offered, 1, "take")!;
        expect([taken.cube, taken.owner, taken.turn, taken.step]).toEqual([2, 1, 0, "roll"]);
        expect(rules.playCube(taken, 0, "double")).toBeNull();
    });

    it("gives the cube's value to the one who offered when dropped", () => {
        const offered = rules.playCube(rolling({ cube: 2, owner: 0 }), 0, "double")!;
        const dropped = rules.playCube(offered, 1, "drop")!;
        expect(dropped.score).toEqual([2, 0]);
        expect(dropped.result).toMatchObject({ winner: 0, points: 2, kind: "dropped" });
        expect(dropped.step).toBe("between");
    });

    it.each([
        ["single", { 20: 14 }, 1],
        ["gammon", { 12: 15 }, 2],
        ["backgammon", { 20: 15 }, 3],
        ["backgammon", { 12: 14, [rules.BAR]: 1 }, 3]
    ])("scores a %s times the cube", (kind, loser, worth) => {
        const state = table({ 0: 1 }, loser, { ...dice(1, 2), cube: 2 });
        const next = rules.playMove(state, 0, rules.movesOf(state)[0]!)!;
        expect(next.result).toEqual({ winner: 0, points: worth * 2, kind });
        expect(next.winner).toBe(worth * 2 >= 5 ? 0 : null);
    });

    it("plays one game with no doubling once a side is a point away", () => {
        const state = table({ 0: 1 }, { 20: 14 }, { ...dice(1, 2), score: [3, 0] });
        const won = rules.playMove(state, 0, rules.movesOf(state)[0]!)!;
        expect(won.score).toEqual([4, 0]);
        const next = rules.roll(won, 1, faces(3, 1))!;
        expect(next.crawford).toBe(true);
        expect(rules.mayDouble({ ...next, step: "roll" }, next.turn)).toBe(false);
        // The game after it has the cube again
        const after = rules.roll(
            {
                ...next,
                step: "between",
                result: { winner: 1, points: 1, kind: "single" },
                score: [4, 1]
            },
            0,
            faces(3, 1)
        )!;
        expect(after.crawford).toBe(false);
    });

    it("leaves the cube out of a single point match", () => {
        const state = rules.startBackgammon(
            parseRules("backgammon", { points: "1" })!,
            seeded("x")
        );
        expect(state.useCube).toBe(false);
    });
});

describe("the match", () => {
    const seatedMatch = (seed: () => number) => {
        let match = engine.createMatch("backgammon", {
            rules: parseRules("backgammon", { points: "3" })!
        });
        const real = Math.random;
        Math.random = seed;
        try {
            match = engine.joinMatch(match, { id: "0", name: "Ana", computer: true })!;
            return engine.joinMatch(match, { id: "1", name: "Ben", computer: true })!;
        } finally {
            Math.random = real;
        }
    };
    const act = (match: engine.Match, seat: number, action: object, random = Math.random) =>
        engine.act(
            match,
            { host: false, playerId: String(seat) },
            actionSchema.parse(action),
            0,
            random
        );

    it("refuses a move out of turn, off the rules or off the schema", () => {
        const match = seatedMatch(seeded("m"));
        const { turn } = match.backgammon!;
        const move = rules.encodeMove(rules.movesOf(match.backgammon!)[0]!);
        expect(act(match, 1 - turn, { type: "move", move })).toBeNull();
        expect(act(match, turn, { type: "move", move: 4095 })).toBeNull();
        expect(act(match, turn, { type: "roll" })).toBeNull();
        expect(actionSchema.safeParse({ type: "cube", do: "triple" }).success).toBe(false);
        expect(act(match, turn, { type: "move", move })).not.toBeNull();
    });

    it("lets the computer finish many matches without one illegal action", () => {
        const kinds = new Set<string>();
        for (let game = 0; game < 40; game++) {
            const random = seeded(`game-${game}`);
            let match = seatedMatch(random);
            const level = [game % 2 ? "hard" : "easy", game % 4 > 1 ? "hard" : "easy"] as const;
            let steps = 0;
            while (match.phase === "playing" && steps++ < 3000) {
                const state = match.backgammon!;
                const seat = rules.dueSide(state);
                const action =
                    state.step === "between"
                        ? ({ type: "roll" } as const)
                        : botMove(state, seat, level[seat], random)!;
                const next = act(match, seat, action, random);
                expect(next, JSON.stringify({ state, action })).not.toBeNull();
                match = next!;
                for (const each of match.backgammon!.sides)
                    expect(each.every((count) => count >= 0)).toBe(true);
                if (match.backgammon!.result) kinds.add(match.backgammon!.result.kind);
            }
            expect(match.phase).toBe("over");
            const winner = match.winner as 0 | 1;
            expect(match.backgammon!.score[winner]).toBeGreaterThanOrEqual(3);
            expect(match.players[winner]!.score).toBe(1);
        }
        expect(kinds.has("single")).toBe(true);
    });
});
