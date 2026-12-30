/** Twin cards through the real engine: what a seat is shown, the turns, the
 *  race, the powers and the computer. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { seeded } from "../../../../arcade/src/lib/party/puzzle/seeded";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { actionSchema, type Action } from "../../../../arcade/src/lib/party/schema";

const NOW = 1_000_000;

function seated(more: Record<string, string | number | boolean> = {}, seed = "s") {
    const rules = parseRules("memory", more)!;
    let match = engine.createMatch("memory", { rules, seed });
    for (let seat = 0; seat < Number(rules.players); seat++)
        match = engine.joinMatch(match, { id: String(seat), name: `P${seat}` }, NOW)!;
    return match;
}

const actor = (seat: number): engine.Actor => ({ host: false, playerId: String(seat) });
const run = (match: engine.Match, seat: number, action: Action, now = NOW) =>
    engine.act(match, actor(seat), action, now, seeded("act"));
const flip = (match: engine.Match, seat: number, card: number, now = NOW) =>
    run(match, seat, { type: "flip", card }, now)!;

/** Two cards alike and one unlike the first, of a board. */
function cards(match: engine.Match, board = 0) {
    const { deck } = match.memory!.boards[board]!;
    const twin = deck.findIndex((face, card) => card > 0 && face === deck[0]);
    const other = deck.findIndex((face) => face !== deck[0]);
    return { twin, other };
}

const view = (match: engine.Match, seat: number | null) =>
    engine.viewFor(match, seat === null ? { host: true, playerId: null } : actor(seat), NOW)
        .memory!;

describe("what a seat is shown", () => {
    it("names no card that lies face down, to anybody", () => {
        const match = seated({ size: "6x6" });
        for (const seat of [0, 1, null]) {
            const shown = view(match, seat);
            expect(shown.cards).toHaveLength(36);
            expect(shown.cards.every((face) => face === null)).toBe(true);
        }
        const wire = JSON.stringify(engine.viewFor(match, actor(0), NOW));
        expect(wire).not.toContain("deck");
        expect(wire).not.toContain("seen");
    });

    it("shows only what has been turned over", () => {
        const match = flip(seated(), 0, 0);
        expect(view(match, 1).cards.flatMap((face, card) => (face === null ? [] : [card]))).toEqual([
            0
        ]);
    });

    it("keeps a peek to whoever asked", () => {
        const match = run(seated({ powers: true }), 0, { type: "power", power: "peek", card: 5 })!;
        expect(view(match, 0).cards[5]).not.toBeNull();
        expect(view(match, 1).cards[5]).toBeNull();
        expect(view(match, null).cards[5]).toBeNull();
        expect(run(match, 0, { type: "power", power: "peek", card: 6 })).toBeNull();
    });

    it("never shows a rival's copy in a race", () => {
        const match = flip(seated({ mode: "race" }), 0, 0);
        expect(view(match, 1).cards.every((face) => face === null)).toBe(true);
        expect(view(match, null).cards).toEqual([]);
    });
});

describe("turns", () => {
    it("lets a match play again and a miss pass", () => {
        const start = seated();
        const { twin, other } = cards(start);
        const matched = flip(flip(start, 0, 0), 0, twin);
        expect(matched.memory).toMatchObject({ turn: 0, pairs: [1, 0] });
        const missed = flip(flip(start, 0, 0), 0, other);
        expect(missed.memory!.turn).toBe(1);
        expect(view(missed, 0).open).toEqual([0, other]);
        expect(run(missed, 0, { type: "flip", card: 3 })).toBeNull();
        // The next card turns the missed pair back
        expect(flip(missed, 1, twin).memory!.boards[0]!.open).toEqual([twin]);
    });

    it("passes on a match where the house says so", () => {
        const start = seated({ keepTurn: false });
        expect(flip(flip(start, 0, 0), 0, cards(start).twin).memory!.turn).toBe(1);
    });

    it("makes a frozen rival sit a turn out", () => {
        const start = seated({ powers: true });
        const frozen = run(start, 0, { type: "power", power: "freeze" })!;
        expect(flip(flip(frozen, 0, 0), 0, cards(start).other).memory!.turn).toBe(0);
    });

    it("shuffles only what is still in play", () => {
        const start = seated({ powers: true });
        const { twin } = cards(start);
        const matched = flip(flip(start, 0, 0), 0, twin);
        const next = run(matched, 0, { type: "power", power: "shuffle" })!.memory!.boards[0]!;
        const before = matched.memory!.boards[0]!;
        expect(next.deck[0]).toBe(before.deck[0]);
        expect(next.deck[twin]).toBe(before.deck[twin]);
        expect([...next.deck].sort()).toEqual([...before.deck].sort());
        expect(next.seen).toEqual([]);
    });
});

describe("race", () => {
    it("is won by the first to find every pair", () => {
        let match = seated({ mode: "race", size: "4x3" });
        const { deck } = match.memory!.boards[1]!;
        expect(match.memory!.boards[0]!.deck).toEqual(deck);
        for (const face of new Set(deck))
            for (const card of deck.flatMap((each, at) => (each === face ? [at] : [])))
                match = flip(match, 1, card);
        expect(match.phase).toBe("over");
        expect(match.memory!.winners).toEqual([1]);
        expect(match.players[1]!.score).toBe(1);
    });

    it("holds a frozen rival for a while", () => {
        const match = run(seated({ mode: "race", powers: true }), 0, {
            type: "power",
            power: "freeze"
        })!;
        expect(run(match, 1, { type: "flip", card: 0 })).toBeNull();
        expect(run(match, 1, { type: "flip", card: 0 }, NOW + 6000)).not.toBeNull();
    });
});

describe("seats and the computer", () => {
    it("starts alone with one seat and waits for four", () => {
        expect(seated({ players: 1 }).phase).toBe("playing");
        expect(seated({ players: 4 }).players).toHaveLength(4);
    });

    it("deals the same daily board to everybody", () => {
        const one = seated({ daily: true }, "a").memory!.boards[0]!.deck;
        expect(seated({ daily: true }, "b").memory!.boards[0]!.deck).toEqual(one);
    });

    it.each(["turns", "race"])("plays legal moves to the end in %s", (mode) => {
        for (const level of ["easy", "hard"] as const)
            for (let game = 0; game < 10; game++) {
                let match = seated({ mode, size: "6x4", powers: true }, `bot${game}`);
                for (let step = 0; step < 4000 && match.phase === "playing"; step++) {
                    const seat = mode === "turns" ? match.memory!.turn : step % 2;
                    const action = computerAction(match, seat, level)!;
                    if (!action) continue;
                    expect(actionSchema.safeParse(action).success).toBe(true);
                    const next = run(match, seat, action);
                    expect(next).not.toBeNull();
                    match = next!;
                }
                expect(match.phase).toBe("over");
            }
    });
});
