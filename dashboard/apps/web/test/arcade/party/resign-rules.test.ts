/** Giving a game up, and the host changing the rules before it starts. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";

const NOW = 1_000_000;
const HOST = { host: true, playerId: null };
const as = (playerId: string) => ({ host: false, playerId });

function seated(count: number) {
    const rules = { ...defaultRules("parchis"), players: String(count) };
    let match = engine.createMatch("parchis", { rules });
    for (let seat = 0; seat < count; seat++)
        match = engine.joinMatch(match, { id: String(seat), name: `P${seat}` }, NOW)!;
    return match;
}

describe("resigning", () => {
    it("gives the game to the rival between two", () => {
        const over = engine.act(seated(2), as("0"), { type: "resign" }, NOW)!;
        expect(over).toMatchObject({ phase: "over", winner: 1 });
        expect(over.race!.winners).toEqual([1]);
    });

    it("hands the seat to a computer with more at the table", () => {
        const next = engine.act(seated(3), as("1"), { type: "resign" }, NOW)!;
        expect(next.phase).toBe("playing");
        expect(next.players[1]!.computer).toBe(true);
        expect(engine.act(next, as("1"), { type: "resign" }, NOW)).toBeNull();
    });
});

describe("the lobby's house rules", () => {
    const lobby = () =>
        engine.joinMatch(engine.createMatch("parchis"), { id: "0", name: "A" }, NOW)!;
    const rules = (over: Record<string, string | boolean>) => ({
        type: "rules" as const,
        rules: { ...defaultRules("parchis"), ...over }
    });

    it("are the host's to change", () => {
        expect(engine.act(lobby(), HOST, rules({ dice: "two" }), NOW)!.rules.dice).toBe("two");
        expect(engine.act(lobby(), as("0"), rules({ dice: "two" }), NOW)).toBeNull();
    });

    it("refuses what the game does not offer, and changes once playing", () => {
        expect(engine.act(lobby(), HOST, rules({ dice: "nine" }), NOW)).toBeNull();
        expect(engine.act(seated(2), HOST, rules({ dice: "two" }), NOW)).toBeNull();
    });
});
