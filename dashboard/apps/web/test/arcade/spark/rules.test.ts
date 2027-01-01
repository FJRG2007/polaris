/** Spark: rounds, fouls, misses, what a screen may claim and what is recorded. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { follow } from "../../../../arcade/src/lib/progress/round";
import * as rules from "../../../../arcade/src/lib/party/reaction/rules";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { computerAction } from "../../../../arcade/src/lib/party/computer";

const NOW = 1_000_000;
const start = (players: number, mode = "together") =>
    rules.startReaction(parseRules("reaction", { players, mode })!, players, "s", NOW);

describe("a signal", () => {
    it("is waited for, and a time before it could have happened is refused", () => {
        const state = start(2);
        expect(state.goAt! - NOW).toBeGreaterThanOrEqual(3000);
        expect(rules.tap(state, 0, 0, 200, NOW)).toBeNull();
        expect(rules.tap(state, 0, 1, 200, state.goAt! + 200)).toBeNull();
        expect(rules.tap(state, 0, 0, 5000, state.goAt! + 5000)).toBeNull();
        expect(rules.tap(state, 0, 0, null, NOW)!.results[0]![0]).toBe(rules.FOUL);
        expect(rules.tap(state, 0, 0, 20, state.goAt! + 20)!.results[0]![0]).toBe(rules.FOUL);
    });

    it("gives the round to the fastest and the match to the most rounds", () => {
        let state = start(2);
        for (let round = 0; round < rules.ROUNDS; round++) {
            const at = state.goAt! + 600;
            state = rules.tap(state, 0, round, 300, at)!;
            state = rules.tap(state, 1, round, round < 3 ? 250 : null, at)!;
        }
        expect(state.points).toEqual([2, 3]);
        expect(state.winners).toEqual([1]);
        expect(rules.averageOf(state.results, 1)).toBe(250);
        expect(rules.bestOf(state.results, 0)).toBe(300);
    });

    it("is missed once its time is up", () => {
        const state = start(2);
        expect(rules.expire(state, state.goAt!)).toBeNull();
        const next = rules.expire(state, rules.dueAt(state)!)!;
        expect(next.results[0]).toEqual([rules.MISS, rules.MISS]);
        expect(next.round).toBe(1);
    });

    it("waits for each player to arm their own in turns, and alone", () => {
        const state = start(1);
        expect(state.mode).toBe("turns");
        expect(state.goAt).toBeNull();
        expect(rules.tap(state, 0, 0, null, NOW)).toBeNull();
        expect(rules.arm(state, 0, NOW)!.goAt! - NOW).toBeGreaterThanOrEqual(1500);
        const two = rules.arm(start(2, "turns"), 0, NOW)!;
        const passed = rules.tap(two, 0, 0, 300, two.goAt! + 300)!;
        expect([passed.turn, passed.goAt]).toEqual([1, null]);
    });
});

describe("a match", () => {
    it("ends by the engine's clock and records an average as the score", () => {
        const house = parseRules("reaction", { players: 1 })!;
        let match = engine.createMatch("reaction", { rules: house, seed: "s" });
        match = engine.joinMatch(match, { id: "0", name: "A" }, NOW)!;
        const actor = { host: true, playerId: "0" };
        const round = { id: "r", startedAt: NOW, tally: new Map(), left: new Set<string>() };
        const seats = { accounts: new Map([["0", "u"]]), computers: new Map() };
        let now = NOW;
        for (let index = 0; index < rules.ROUNDS; index++) {
            match = engine.act(match, actor, { type: "arm" }, now)!;
            expect(match.deadline).toBe(rules.dueAt(match.reaction!));
            // The last signal is left unanswered
            if (index === rules.ROUNDS - 1) break;
            now = match.reaction!.goAt! + 200;
            match = engine.act(match, actor, { type: "tap", round: index, ms: 200 }, now)!;
        }
        const over = engine.tick(match, match.deadline!)!;
        expect(over.phase).toBe("over");
        const [result] = follow(round, match, over, seats, now).results;
        expect(result).toMatchObject({ outcome: "solo", score: 200 });
        expect(result!.events.flash).toBe(1);
    });

    it("is played by the computer, no faster than the rules allow", () => {
        let match = engine.createMatch("reaction", {
            rules: parseRules("reaction", {})!,
            seed: "s"
        });
        match = engine.joinMatch(match, { id: "0", name: "A" }, NOW)!;
        match = engine.joinMatch(match, { id: "1", name: "PC", computer: true }, NOW)!;
        const action = computerAction(match, 1, "hard")!;
        const actor = { host: false, playerId: "1" };
        expect(engine.act(match, actor, action, NOW)).toBeNull();
        const ms = (action as { ms: number }).ms;
        expect(engine.act(match, actor, action, match.reaction!.goAt! + ms)).not.toBeNull();
    });
});
