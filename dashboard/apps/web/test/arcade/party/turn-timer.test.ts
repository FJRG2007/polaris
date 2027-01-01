/** The turn timer: what is done for a seat that lets its turn run out. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import type { PartyKind } from "../../../../arcade/src/lib/party/schema";
import { timeoutTurn } from "../../../../arcade/src/lib/party/turn-timeout";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";

const NOW = 1_000_000;
const SECOND = 1000;

function seated(kind: PartyKind, turnTimer: string) {
    const rules = { ...defaultRules(kind), turnTimer, ...(kind === "parchis" ? { players: "2" } : {}) };
    let match = engine.createMatch(kind, { rules });
    for (const id of ["0", "1"]) match = engine.joinMatch(match, { id, name: `P${id}` }, NOW)!;
    return match;
}

describe("the turn timer", () => {
    it("is off unless the house turns it on", () => {
        const match = seated("parchis", "off");
        expect(match.turnDue).toBeNull();
        expect(timeoutTurn(match, NOW + 3600 * SECOND)).toBeNull();
    });

    it("throws the dice for a seat whose time is up, and not before", () => {
        const match = seated("parchis", "15");
        expect(match.turnDue).toBe(NOW + 15 * SECOND);
        expect(timeoutTurn(match, NOW + 14 * SECOND)).toBeNull();
        const next = timeoutTurn(match, NOW + 15 * SECOND, () => 0.5)!;
        expect(next.race!.rolls).toBe(1);
        expect(next.timeouts[0]).toBe(1);
    });

    it("gives the seat to the computer after three turns missed in a row", () => {
        let match = seated("three", "15");
        let now = NOW;
        for (let turn = 0; turn < 5; turn++) {
            now += 15 * SECOND;
            match = timeoutTurn(match, now, () => 0.5)!;
        }
        expect(match.players[0]!.computer).toBe(true);
    });

    it("stops counting once the seat plays again", () => {
        const missed = timeoutTurn(seated("three", "15"), NOW + 15 * SECOND)!;
        const free = missed.board.findIndex((cell) => cell === null);
        const other = engine.act(missed, { host: false, playerId: "1" }, { type: "move", move: free }, NOW)!;
        const open = other.board.findIndex((cell) => cell === null);
        const back = engine.act(other, { host: false, playerId: "0" }, { type: "move", move: open }, NOW)!;
        expect(back.timeouts[0]).toBe(0);
    });
});
