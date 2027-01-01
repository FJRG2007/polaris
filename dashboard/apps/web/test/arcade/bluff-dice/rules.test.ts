/** Bluffing dice: bids, calls with ones wild, lost dice, hidden cups and the computer. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as rules from "../../../../arcade/src/lib/party/bluff/rules";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { seeded } from "../../../../arcade/src/lib/party/puzzle/seeded";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";

const set = defaultRules("bluff");
const random = seeded("cups");

const table = (
    dice: number[][],
    extra: Partial<rules.BluffState> = {}
): rules.BluffState => ({ ...rules.startBluff(dice.length, 0, random), dice, ...extra });

const bid = (seat: number, count: number, face: number) => ({ bid: { seat, count, face } });

describe("bids", () => {
    it("must raise the count, or the face at the same count", () => {
        const held = { count: 3, face: 4 };
        expect(rules.outbids(held, 3, 5, 10, set)).toBe(true);
        expect(rules.outbids(held, 4, 2, 10, set)).toBe(true);
        expect(rules.outbids(held, 3, 4, 10, set)).toBe(false);
        expect(rules.outbids(held, 2, 6, 10, set)).toBe(false);
        expect(rules.outbids(held, 11, 6, 10, set)).toBe(false);
        expect(rules.outbids(null, 1, 1, 10, set)).toBe(false);
        expect(rules.outbids(null, 1, 1, 10, { ...set, wild: false })).toBe(true);
    });

    it("pass the turn, skipping whoever is out, and refuse the wrong seat", () => {
        const state = table([[2, 2], [], [3]]);
        const action = { do: "bid" as const, count: 1, face: 2 };
        expect(rules.bluffAct(state, 2, action, set, random)).toBeNull();
        expect(rules.bluffAct(state, 0, action, set, random)!.turn).toBe(2);
    });

    it("cannot be called before there is one", () => {
        const state = table([[2], [3]]);
        expect(rules.bluffAct(state, 0, { do: "liar" }, set, random)).toBeNull();
        expect(rules.bluffAct(state, 0, { do: "next" }, set, random)).toBeNull();
    });
});

describe("a call", () => {
    const dice = [
        [1, 3, 4],
        [3, 5, 6]
    ];

    it("counts ones as wild, and the caller pays for a true bid", () => {
        const next = rules.bluffAct(
            table(dice, bid(1, 3, 3)),
            0,
            { do: "liar" },
            set,
            random
        )!;
        expect(next.reveal).toMatchObject({ found: 3, seat: 0, change: -1 });
        expect(next.dice[0]).toHaveLength(2);
        expect(next.opener).toBe(0);
    });

    it("makes the bidder pay for a lie, and without wild ones too", () => {
        const plain = { ...set, wild: false };
        const next = rules.bluffAct(
            table(dice, bid(1, 3, 3)),
            0,
            { do: "liar" },
            plain,
            random
        )!;
        expect(next.reveal).toMatchObject({ found: 2, seat: 1 });
        expect(next.dice[1]).toHaveLength(2);
    });

    it("gives a die back for an exact one, never past five, and takes one otherwise", () => {
        const win = rules.bluffAct(table(dice, bid(1, 3, 3)), 0, { do: "exact" }, set, random)!;
        expect(win.reveal!.change).toBe(1);
        expect(win.dice[0]).toHaveLength(4);
        const full = table(
            [
                [3, 3, 3, 3, 3],
                [2]
            ],
            bid(1, 5, 3)
        );
        expect(rules.bluffAct(full, 0, { do: "exact" }, set, random)!.reveal!.change).toBe(0);
        const miss = rules.bluffAct(table(dice, bid(1, 4, 3)), 0, { do: "exact" }, set, random)!;
        expect(miss.dice[0]).toHaveLength(2);
        const off = { ...set, exact: false };
        expect(
            rules.bluffAct(table(dice, bid(1, 3, 3)), 0, { do: "exact" }, off, random)
        ).toBeNull();
    });

    it("knocks a player out and ends with the last holding dice", () => {
        const three = table([[2], [3, 3], [4]], bid(1, 1, 2));
        const next = rules.bluffAct({ ...three, turn: 0 }, 0, { do: "liar" }, set, random)!;
        expect(next.dice[0]).toHaveLength(0);
        expect(next.winners).toBeNull();
        expect(next.opener).toBe(1);
        const two = table([[2], [3]], bid(1, 1, 5));
        const last = rules.bluffAct(two, 0, { do: "liar" }, set, random)!;
        expect(last.winners).toEqual([0]);
    });
});

describe("hidden dice", () => {
    const seated = () => {
        let match = engine.createMatch("bluff", { rules: set });
        for (const id of ["a", "b", "c"])
            match = engine.joinMatch(match, { id, name: id })!;
        return match;
    };

    it("sends a seat only its own faces until a bid is called", () => {
        const match = seated();
        const view = engine.viewFor(match, { host: false, playerId: "b" }, 0);
        expect(view.bluff!.dice).toEqual([null, match.bluff!.dice[1], null]);
        expect(view.bluff!.counts).toEqual([5, 5, 5]);
        const watching = engine.viewFor(match, { host: true, playerId: null }, 0);
        expect(watching.bluff!.dice).toEqual([null, null, null]);
        expect(JSON.stringify(watching)).not.toContain(JSON.stringify(match.bluff!.dice[0]));
    });

    it("shows every cup as it was once called", () => {
        const match = seated();
        const bidding = engine.act(
            match,
            { host: false, playerId: "a" },
            { type: "bluff", do: "bid", count: 15, face: 6 },
            0
        )!;
        const called = engine.act(
            bidding,
            { host: false, playerId: "b" },
            { type: "bluff", do: "liar" },
            0
        )!;
        const view = engine.viewFor(called, { host: false, playerId: "c" }, 0).bluff!;
        expect(view.dice).toEqual(match.bluff!.dice);
    });
});

describe("the computer", () => {
    it("reads the odds", () => {
        expect(rules.atLeast(0, 5, 1 / 3)).toBe(1);
        expect(rules.atLeast(6, 5, 1 / 3)).toBe(0);
        expect(rules.atLeast(1, 2, 0.5)).toBeCloseTo(0.75);
    });

    it("always plays a legal move to the end of many games", () => {
        for (let game = 0; game < 120; game++) {
            const dealt = seeded(`bluff-${game}`);
            const players = 2 + (game % 5);
            const house = { ...set, players, wild: game % 3 !== 0, exact: game % 4 !== 0 };
            const level = game % 2 ? "hard" : "easy";
            let match = engine.createMatch("bluff", { rules: house });
            for (let seat = 0; seat < players; seat++)
                match = engine.joinMatch(match, {
                    id: String(seat),
                    name: `Bot ${seat}`,
                    computer: true
                })!;
            let steps = 0;
            while (match.phase !== "over") {
                const found = match.players
                    .map((_, seat) => ({ seat, action: computerAction(match, seat, level) }))
                    .find((each) => each.action !== null)!;
                expect(found, "somebody must have a move").toBeTruthy();
                expect(actionSchema.safeParse(found.action).success).toBe(true);
                const next = engine.act(
                    match,
                    { host: false, playerId: String(found.seat) },
                    found.action!,
                    0,
                    dealt
                );
                expect(next, JSON.stringify(found.action)).not.toBeNull();
                match = next!;
                expect(++steps).toBeLessThan(2000);
            }
            expect(match.bluff!.winners).toHaveLength(1);
        }
    }, 120_000);
});
