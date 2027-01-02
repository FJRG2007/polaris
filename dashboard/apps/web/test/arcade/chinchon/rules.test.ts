import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as deck from "../../../../arcade/src/lib/party/cards/spanish";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { TUTORIALS } from "../../../../arcade/src/lib/party/tutorials";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import * as chinchon from "../../../../arcade/src/lib/party/chinchon/game";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { attempt, openStep } from "../../../../arcade/src/screens/kit/party/tutorial-engine";
import { arrange, isChinchon, isMeld } from "../../../../arcade/src/lib/party/chinchon/melds";

const [COINS, CUPS, SWORDS, CLUBS] = [0, 1, 2, 3];
const card = deck.cardOf;
const rules = (extra: Record<string, unknown> = {}) => parseRules("chinchon", extra)!;
const run = (suit: number, ranks: number[]) => ranks.map((rank) => card(suit, rank));
const [JOKER] = deck.JOKERS;

/** A seat about to throw from eight cards. */
function discarding(
    mine: number[],
    theirs: number[],
    over: Partial<chinchon.ChinchonState> = {},
    extra: Record<string, unknown> = {}
) {
    const set = rules({ players: 2, ...extra });
    const dealt = chinchon.startDeal(2, 0, set);
    return {
        rules: set,
        state: {
            ...dealt,
            step: "discard" as const,
            table: { ...dealt.table, hands: [mine, theirs] },
            ...over
        }
    };
}

const SPARE = card(SWORDS, 12);
const SEVEN = run(COINS, [1, 2, 3, 4, 5, 6, 7]);
const CLEAN = [...run(COINS, [1, 2, 3, 4]), ...[COINS, CUPS, CLUBS].map((suit) => card(suit, 5))];
const LOOSE = [
    card(CUPS, 1),
    card(CUPS, 3),
    card(CUPS, 6),
    card(CLUBS, 7),
    card(CLUBS, 2),
    card(SWORDS, 4),
    card(SWORDS, 10)
];

describe("melds", () => {
    it("takes sets of a rank and runs of a suit of three or more", () => {
        expect(isMeld([card(COINS, 4), card(CUPS, 4), card(CLUBS, 4)])).toBe(true);
        expect(isMeld(run(CUPS, [5, 6, 7]))).toBe(true);
        // Without the 8 and 9 the jack follows the seven
        expect(isMeld(run(CUPS, [6, 7, 10]))).toBe(true);
        expect(isMeld(run(CUPS, [6, 7, 10]), true)).toBe(false);
        expect(isMeld(run(CUPS, [7, 8, 9]), true)).toBe(true);
        expect(isMeld(run(CUPS, [5, 6]))).toBe(false);
        expect(isMeld([card(CUPS, 5), card(CUPS, 6), card(COINS, 7)])).toBe(false);
    });

    it("lets a joker stand for what is missing", () => {
        expect(isMeld([card(CUPS, 4), card(CUPS, 6), JOKER])).toBe(true);
        expect(isMeld([card(CUPS, 4), card(COINS, 4), JOKER])).toBe(true);
        expect(isMeld([card(CUPS, 4), card(CUPS, 7), JOKER])).toBe(false);
        expect(isMeld([card(CUPS, 4), JOKER, deck.JOKERS[1]])).toBe(false);
    });

    it("finds the grouping that leaves the least", () => {
        // The five of coins serves the run or the set, not both
        const laid = arrange([
            ...run(COINS, [3, 4, 5]),
            card(CUPS, 5),
            card(SWORDS, 5),
            card(CLUBS, 5),
            card(CLUBS, 2)
        ]);
        expect(laid.points).toBe(2);
        expect(laid.melds).toHaveLength(2);
    });

    it("knows a chinchon from two runs", () => {
        expect(isChinchon(SEVEN)).toBe(true);
        expect(isChinchon(CLEAN)).toBe(false);
        expect(isChinchon([...SEVEN.slice(0, 6), JOKER])).toBe(false);
    });
});

describe("closing", () => {
    const close = (state: chinchon.ChinchonState, set: ReturnType<typeof rules>) =>
        chinchon.actChinchon(state, 0, { do: "close", card: SPARE }, set);

    it("is allowed only with little enough left over", () => {
        const almost = [...run(COINS, [1, 2, 3, 4, 5, 6]), card(CUPS, 5), SPARE];
        const held = discarding(almost, LOOSE);
        expect(close(held.state, held.rules)).not.toBeNull();
        const strict = discarding(almost, LOOSE, {}, { close: 3 });
        expect(close(strict.state, strict.rules)).toBeNull();
    });

    it("takes ten off for laying everything down and adds what others hold", () => {
        const held = discarding([...CLEAN, SPARE], LOOSE);
        const after = close(held.state, held.rules)!;
        expect(after.scores).toEqual([-10, 1 + 3 + 6 + 7 + 2 + 4 + 10]);
        expect(after.winner).toBeNull();
        expect(after.step).toBe("scored");
    });

    it("wins outright with a chinchon where the rule is on", () => {
        const held = discarding([...SEVEN, SPARE], LOOSE);
        expect(close(held.state, held.rules)!.winner).toBe(0);
        const off = discarding([...SEVEN, SPARE], LOOSE, {}, { chinchonWins: false });
        const after = close(off.state, off.rules)!;
        expect(after.winner).toBeNull();
        expect(after.scores[0]).toBe(-10);
    });

    it("puts a player out at the limit and ends with one left", () => {
        const two = discarding([...CLEAN, SPARE], LOOSE, { scores: [0, 80] });
        const after = close(two.state, two.rules)!;
        expect(after.out).toEqual([false, true]);
        expect(after.winner).toBe(0);
        const lower = discarding([...CLEAN, SPARE], LOOSE, { scores: [0, 20] }, { limit: "50" });
        expect(close(lower.state, lower.rules)!.winner).toBe(0);
    });

    it("deals the next hand only to those still in", () => {
        const set = rules({ players: 3 });
        const next = chinchon.actChinchon(
            {
                ...chinchon.startDeal(3, 0, set),
                step: "scored",
                out: [false, true, false],
                scores: [10, 120, 20]
            },
            0,
            { do: "next" },
            set
        )!;
        expect(next.table.hands.map((hand) => hand.length)).toEqual([7, 0, 7]);
        expect(next.turn).not.toBe(1);
        expect(next.scores).toEqual([10, 120, 20]);
    });

    it("does not let the card just taken be thrown back", () => {
        const held = discarding([...LOOSE, SPARE], CLEAN, { taken: SPARE });
        expect(
            chinchon.actChinchon(held.state, 0, { do: "play", card: SPARE }, held.rules)
        ).toBeNull();
    });
});

function seated(seats: number, set: Record<string, unknown> = {}, computers = true) {
    let match = engine.createMatch("chinchon", { rules: rules({ players: seats, ...set }) });
    for (let seat = 0; seat < seats; seat++)
        match = engine.joinMatch(match, {
            id: String(seat),
            name: `P${seat}`,
            computer: computers
        })!;
    return match;
}

describe("the table", () => {
    it("deals seven each from the deck the rules ask for", () => {
        const match = seated(6, { eightNine: true, jokers: true });
        const { draw, discard, hands } = match.chinchon!.table;
        expect(hands.every((hand) => hand.length === 7)).toBe(true);
        const all = [...draw, ...discard, ...hands.flat()];
        expect(new Set(all).size).toBe(50);
    });

    it("sends a seat its own hand and never another's nor the stock", () => {
        const match = seated(3, {}, false);
        for (let seat = 0; seat < 3; seat++) {
            const view = engine.viewFor(match, { host: false, playerId: String(seat) }, 0);
            expect(view.chinchon!.hand).toEqual(match.chinchon!.table.hands[seat]);
            expect(view.chinchon).not.toHaveProperty("table");
            expect(view.chinchon!.shown).toBeNull();
            expect(JSON.stringify(view)).not.toContain("seed");
        }
        const tv = engine.viewFor(match, { host: true, playerId: null }, 0);
        expect(tv.chinchon!.hand).toEqual([]);
    });

    it.each(["easy", "hard"] as const)("is played out by a %s computer", (level) => {
        for (let game = 0; game < 4; game++) {
            const extra = game % 2 ? { jokers: true, eightNine: true } : {};
            let match = seated(2 + game, extra);
            for (let turn = 0; turn < 4000 && match.phase === "playing"; turn++) {
                const seat = match.players.findIndex(
                    (_, at) => computerAction(match, at, level) !== null
                );
                const action = computerAction(match, seat, level)!;
                expect(actionSchema.safeParse(action).success).toBe(true);
                const next = engine.act(match, { host: false, playerId: String(seat) }, action, 0);
                expect(next, JSON.stringify(action)).not.toBeNull();
                match = next!;
            }
            expect(match.phase).toBe("over");
        }
    });

    it("takes each tutorial step's move", () => {
        const text = { you: "You", rival: "Computer", quiz: { title: "", questions: [] } };
        TUTORIALS.chinchon!.forEach((step, index) => {
            const opened = openStep(TUTORIALS.chinchon!, index, text, 0);
            expect(attempt(opened, step, step.move).done, step.id).toBe(true);
        });
    });
});
