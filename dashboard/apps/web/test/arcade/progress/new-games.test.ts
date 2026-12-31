/** The newest party games count towards progress like the older ones. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { ACHIEVEMENTS } from "../../../../arcade/src/lib/progress/achievements";
import { follow, hasStarted, type Round } from "../../../../arcade/src/lib/progress/round";

const seats = {
    accounts: new Map([
        ["a", "ana"],
        ["b", "ben"]
    ]),
    computers: new Map()
};

describe("progress of the newest games", () => {
    it("has common achievements for each, and no computer to beat on the wheel", () => {
        for (const game of ["trivia", "shed", "memory", "mines"])
            expect(ACHIEVEMENTS.some((each) => each.id === `${game}.firstWin`)).toBe(true);
        expect(ACHIEVEMENTS.some((each) => each.id === "trivia.beatHard")).toBe(false);
    });

    it("settles a puzzle by who its rules name the winner", () => {
        const rules = { size: "4x3", mode: "turns", players: 2 };
        let match = engine.createMatch("memory", {
            rules: { ...engine.createMatch("memory").rules, ...rules },
            seed: "test"
        });
        let round: Round | null = null;
        const step = (next: engine.Match) => {
            const moved = follow(round, match, next, seats, Date.now());
            round = moved.round;
            match = next;
            return moved.results;
        };
        step(engine.joinMatch(match, { id: "a", name: "Ana" })!);
        step(engine.joinMatch(match, { id: "b", name: "Ben" })!);
        expect(hasStarted(match)).toBe(false);
        const deck = match.memory!.boards[0]!.deck;
        const pairs = [...new Set(deck)].map((face) =>
            deck.flatMap((each, card) => (each === face ? [card] : []))
        );
        const results = pairs.flat().flatMap((card) => {
            const actor = { host: false, playerId: match.players[match.memory!.turn]!.id };
            return step(engine.act(match, actor, { type: "flip", card }, Date.now())!);
        });
        expect(hasStarted(match)).toBe(true);
        // Whoever opens keeps the turn on a pair, so takes them all
        expect(results.map((each) => [each.userId, each.outcome]).sort()).toEqual([
            ["ana", "win"],
            ["ben", "loss"]
        ]);
    });
});
