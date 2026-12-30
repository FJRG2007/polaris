/** The shared card table: the deck, the shuffle, the piles and hidden hands. */

import { describe, expect, it } from "vitest";
import * as table from "../../../../arcade/src/lib/party/cards/table";
import { DECK, points } from "../../../../arcade/src/lib/party/shed/cards";
import { freshSeed, shuffled } from "../../../../arcade/src/lib/party/cards/random";

const SEED = [1, 2, 3, 4, 5, 6, 7, 8];
const ALL = Array.from({ length: 108 }, (_, card) => card);
const everything = (t: table.Table) => [...t.draw, ...t.discard, ...t.hands.flat()].sort((a, b) => a - b);

describe("the deck", () => {
    it("holds 108 cards in the classic counts", () => {
        expect(DECK).toHaveLength(108);
        for (const color of [0, 1, 2, 3]) {
            const own = DECK.filter((card) => card.color === color);
            expect(own).toHaveLength(25);
            expect(own.filter((card) => card.face === "0")).toHaveLength(1);
            for (const face of ["1", "9", "skip", "reverse", "two"])
                expect(own.filter((card) => card.face === face)).toHaveLength(2);
        }
        expect(DECK.filter((card) => card.face === "wild")).toHaveLength(4);
        expect(DECK.filter((card) => card.face === "four")).toHaveLength(4);
        expect(ALL.reduce((sum, card) => sum + points(card), 0)).toBe(1240);
    });
});

describe("the shuffle", () => {
    it("is a permutation that its seed and stream replay", () => {
        const one = shuffled(ALL, SEED, 0);
        expect([...one].sort((a, b) => a - b)).toEqual(ALL);
        expect(shuffled(ALL, SEED, 0)).toEqual(one);
        expect(shuffled(ALL, SEED, 1)).not.toEqual(one);
        expect(shuffled(ALL, [9, 2, 3, 4, 5, 6, 7, 8], 0)).not.toEqual(one);
    });

    it("draws a new seed every time", () => {
        expect(freshSeed()).toHaveLength(8);
        expect(freshSeed()).not.toEqual(freshSeed());
    });
});

describe("the table", () => {
    it("deals every card exactly once", () => {
        const dealt = table.deal(108, 10, 7, SEED);
        expect(dealt.hands.map((hand) => hand.length)).toEqual(Array(10).fill(7));
        expect(everything(dealt)).toEqual(ALL);
    });

    it("refills the draw pile from under the top discard", () => {
        const dealt = table.deal(108, 2, 7, SEED);
        const spent = { ...dealt, draw: dealt.draw.slice(0, 1), discard: dealt.draw.slice(1) };
        const { table: after, drawn, reshuffled } = table.drawCards(spent, 0, 3);
        expect(reshuffled).toBe(true);
        expect(drawn).toHaveLength(3);
        expect(after.discard).toEqual([spent.discard.at(-1)]);
        expect(everything(after)).toEqual(ALL);
    });

    it("draws what there is when nothing is left to shuffle", () => {
        const dealt = table.deal(10, 2, 5, SEED);
        const { drawn } = table.drawCards({ ...dealt, discard: [] }, 0, 4);
        expect(drawn).toEqual([]);
    });

    it("moves hands round and refuses a card that is not held", () => {
        const dealt = table.deal(108, 3, 2, SEED);
        const [a, b, c] = dealt.hands;
        expect(table.rotateHands(dealt, 1).hands).toEqual([c, a, b]);
        expect(table.rotateHands(dealt, -1).hands).toEqual([b, c, a]);
        expect(table.swapHands(dealt, 0, 2).hands).toEqual([c, b, a]);
        expect(table.discardCard(dealt, 0, b![0]!)).toBeNull();
        expect(table.seatAfter(0, -1, 4)).toBe(3);
    });

    it("shows a seat its own cards and only the others' counts", () => {
        const dealt = table.deal(108, 4, 7, SEED);
        const seen = table.seenBy(dealt, 2);
        expect(seen).toEqual({ hand: dealt.hands[2], counts: [7, 7, 7, 7] });
        expect(table.seenBy(dealt, null).hand).toEqual([]);
    });
});
