/** Every rule of Prism Rush and each of its house variants. */

import { describe, expect, it } from "vitest";
import { botAction } from "../../../../arcade/src/lib/party/shed/bot";
import { DECK } from "../../../../arcade/src/lib/party/shed/cards";
import * as game from "../../../../arcade/src/lib/party/shed/game";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";

const SEED = [1, 2, 3, 4, 5, 6, 7, 8];
const rules = (over: Record<string, string | number | boolean> = {}) => ({
    ...defaultRules("shed"),
    ...over
});

/** A card by color and face; `nth` picks between the pairs. */
const c = (color: number | null, face: string, nth = 0) =>
    DECK.map((card, id) => ({ ...card, id })).filter(
        (card) => card.color === color && card.face === face
    )[nth]!.id;

const ruby5 = c(0, "5");
const fill = (from: number) => [c(3, "1", from), c(3, "2", from)];

function table(
    hands: number[][],
    over: Partial<game.ShedState> = {},
    top = ruby5
): game.ShedState {
    const used = new Set([top, ...hands.flat()]);
    const base = game.startRound(hands.length, 0, rules(), SEED);
    return {
        ...base,
        color: DECK[top]!.color ?? 0,
        table: {
            ...base.table,
            hands,
            discard: [top],
            draw: DECK.map((_, id) => id).filter((id) => !used.has(id))
        },
        ...over
    };
}

type Over = Omit<Extract<game.CardAction, { do: "play" }>, "type" | "do" | "card">;
const play = (s: game.ShedState, seat: number, card: number, r = rules(), over: Over = {}) =>
    game.act(s, seat, { type: "card", do: "play", card, ...over }, r);
const act = (
    s: game.ShedState,
    seat: number,
    what: "draw" | "pass" | "take" | "challenge" | "call" | "catch" | "next",
    r = rules()
) => game.act(s, seat, { type: "card", do: what }, r);
const counts = (s: game.ShedState) => s.table.hands.map((hand) => hand.length);

describe("a round", () => {
    it("opens on a number, with the chosen hand size", () => {
        for (let i = 0; i < 50; i++) {
            const s = game.startRound(4, 1, rules({ cards: 9 }));
            expect(counts(s)).toEqual([9, 9, 9, 9]);
            expect(DECK[s.table.discard[0]!]!.face).toMatch(/^\d$/);
            expect(s.turn).toBe(1);
            expect(s.table.draw.length + 1 + 36).toBe(108);
        }
    });

    it("takes a matching color, mark or wild, and nothing else", () => {
        const hand = [c(0, "9"), c(1, "5"), c(2, "3"), c(null, "wild")];
        const s = table([hand, fill(0)]);
        expect(game.options(s, 0, rules()).playable).toEqual([hand[0], hand[1], hand[3]]);
        expect(play(s, 0, hand[2]!)).toBeNull();
        expect(play(s, 1, c(3, "1"))).toBeNull();
        expect(play(s, 0, c(null, "wild"))).toBeNull();
        expect(play(s, 0, c(null, "wild"), rules(), { color: 2 })!.color).toBe(2);
        expect(play(s, 0, hand[1]!)).toMatchObject({ color: 1, turn: 1 });
    });

    it("skips, reverses and, for two players, reverse skips", () => {
        const three = (card: number) => table([[card, ...fill(0)], fill(1), [c(2, "4")]]);
        expect(play(three(c(0, "skip")), 0, c(0, "skip"))!.turn).toBe(2);
        expect(play(three(c(0, "reverse")), 0, c(0, "reverse"))).toMatchObject({
            turn: 2,
            direction: -1
        });
        const two = table([[c(0, "reverse"), ...fill(0)], fill(1)]);
        expect(play(two, 0, c(0, "reverse"))!.turn).toBe(0);
    });

    it("makes the next seat draw two or four and miss its turn", () => {
        const s = table([[c(0, "two"), ...fill(0)], fill(1), [c(2, "4")]]);
        const after = play(s, 0, c(0, "two"))!;
        expect(counts(after)).toEqual([2, 4, 1]);
        expect(after).toMatchObject({ turn: 2, pending: null, target: 1 });
    });

    it("draws one, then lets it be played or kept", () => {
        const s = table([[c(2, "3"), c(2, "4")], fill(0)]);
        const fits = { ...s, table: { ...s.table, draw: [c(0, "1")] } };
        const drawn = act(fits, 0, "draw")!;
        expect(drawn).toMatchObject({ step: "drawn", turn: 0 });
        expect(game.options(drawn, 0, rules()).playable).toEqual([c(0, "1")]);
        expect(act(drawn, 0, "draw")).toBeNull();
        expect(act(drawn, 0, "pass")!.turn).toBe(1);
        const forced = rules({ forcePlay: true });
        expect(act(drawn, 0, "pass", forced)).toBeNull();
        const misses = { ...s, table: { ...s.table, draw: [c(3, "9")] } };
        expect(act(misses, 0, "draw")).toMatchObject({ step: "play", turn: 1 });
    });

    it("draws until something fits where the house says so", () => {
        const s = table([[c(2, "3")], fill(0)]);
        const stacked = { ...s, table: { ...s.table, draw: [c(0, "1"), c(3, "9"), c(2, "9")] } };
        const after = act(stacked, 0, "draw", rules({ drawUntil: true }))!;
        expect(counts(after)[0]).toBe(4);
        expect(after).toMatchObject({ step: "drawn", drawn: c(0, "1") });
    });

    it("ends a stalled table on the lightest hand", () => {
        const s = table([[c(2, "9")], [c(2, "1")]]);
        const empty = { ...s, table: { ...s.table, draw: [] } };
        const after = act(act(empty, 0, "draw")!, 1, "draw")!;
        expect(after).toMatchObject({ step: "scored", roundWinner: 1 });
    });
});

describe("the wild +4 challenge", () => {
    const bluffing = () => table([[c(null, "four"), c(0, "1")], fill(0), [c(2, "4")]]);
    const honest = () => table([[c(null, "four"), c(2, "1")], fill(0), [c(2, "4")]]);
    const played = (s: game.ShedState) => play(s, 0, c(null, "four"), rules(), { color: 3 })!;

    it("makes a bluffer draw the four", () => {
        const after = act(played(bluffing()), 1, "challenge")!;
        expect(counts(after)).toEqual([5, 2, 1]);
        expect(after).toMatchObject({ turn: 1, pending: null });
    });

    it("costs a wrong challenger six and the turn", () => {
        const after = act(played(honest()), 1, "challenge")!;
        expect(counts(after)).toEqual([1, 8, 1]);
        expect(after.turn).toBe(2);
    });

    it("can be taken without a fight, and never says whether it was a bluff", () => {
        const s = played(bluffing());
        expect(counts(act(s, 1, "take")!)).toEqual([1, 6, 1]);
        expect(game.shedView(s, 1, rules()).pending).toEqual({ count: 4, face: "four" });
    });

    it("off, allows a +4 only with none of the color and applies it at once", () => {
        const off = rules({ challenge: false });
        expect(game.options(bluffing(), 0, off).playable).not.toContain(c(null, "four"));
        const after = play(honest(), 0, c(null, "four"), off, { color: 3 })!;
        expect(counts(after)).toEqual([1, 6, 1]);
    });
});

describe("cards owed", () => {
    const four = c(null, "four");
    const owed = () =>
        play(table([[four, ...fill(0)], fill(1)]), 0, four, rules(), { color: 1 })!;

    it("wait for the answer, then reach the hand that takes them", () => {
        const s = owed();
        expect(counts(s)).toEqual([2, 2]);
        expect(game.options(s, 1, rules())).toMatchObject({ take: true, draw: false });
        expect(counts(act(s, 1, "take")!)).toEqual([2, 6]);
        // Seat 0 held no ruby, so the challenge is lost
        expect(counts(act(s, 1, "challenge")!)).toEqual([2, 8]);
    });

    it("are taken or challenged by the computer", () => {
        for (const level of ["easy", "hard"] as const) {
            const s = owed();
            const action = botAction(game.shedView(s, 1, rules()), 1, level, rules())!;
            if (action.type !== "card") throw new Error("not a card move");
            expect(["take", "challenge"]).toContain(action.do);
            expect(counts(game.act(s, 1, action, rules())!)[1]).toBeGreaterThanOrEqual(6);
        }
    });

    it("are taken at once with the challenge off", () => {
        const off = rules({ challenge: false });
        const s = play(table([[four, ...fill(0)], fill(1)]), 0, four, off, { color: 1 })!;
        expect(counts(s)).toEqual([2, 6]);
        expect(s.pending).toBeNull();
    });
});

describe("drawing by choice", () => {
    it.each([false, true])("is allowed while holding a card that fits (forcePlay %s)", (force) => {
        const house = rules({ forcePlay: force });
        const s = table([[c(0, "9"), ...fill(0)], fill(1)]);
        expect(game.options(s, 0, house)).toMatchObject({ draw: true, playable: [c(0, "9")] });
        expect(counts(act(s, 0, "draw", house)!)[0]).toBe(4);
    });
});

describe("stacking", () => {
    const two = c(0, "two");
    const answer = (mine: number) =>
        table([[two, ...fill(0)], [mine, c(2, "4")], [c(2, "6")]], { color: 0 }, ruby5);

    it("passes +2 on +2 along", () => {
        const r = rules({ stackTwo: true });
        const s = play(answer(c(1, "two")), 0, two, r)!;
        expect(s.pending?.count).toBe(2);
        const after = play(s, 1, c(1, "two"), r)!;
        expect(after.pending).toBeNull();
        expect(counts(after)).toEqual([2, 1, 5]);
    });

    it("stacks +4 on +4", () => {
        const r = rules({ stackFour: true });
        const s = table([[c(null, "four"), c(2, "1")], [c(null, "four", 1), c(2, "2")], [c(2, "3")]]);
        const first = play(s, 0, c(null, "four"), r, { color: 1 })!;
        const second = play(first, 1, c(null, "four", 1), r, { color: 2 })!;
        expect(second.pending?.count).toBe(8);
        expect(counts(act(second, 2, "take", r)!)[2]).toBe(9);
    });

    it("keeps +2 on +4 and +4 on +2 as separate rules", () => {
        const onFour = table([[c(null, "four"), c(2, "1")], [c(1, "two"), c(2, "2")]]);
        const four = (r: ReturnType<typeof rules>) =>
            play(onFour, 0, c(null, "four"), r, { color: 1 })!;
        expect(game.options(four(rules()), 1, rules()).playable).toEqual([]);
        const r = rules({ twoOnFour: true });
        expect(game.options(four(r), 1, r).playable).toEqual([c(1, "two")]);

        const s = answer(c(null, "four"));
        const back = rules({ fourOnTwo: true });
        expect(game.options(play(s, 0, two, back)!, 1, back).playable).toEqual([c(null, "four")]);
        // Neither lets the other through
        expect(game.options(play(s, 0, two, r)!, 1, r).playable).toEqual([]);
    });
});

describe("jumping in", () => {
    const twin = c(0, "5", 1);
    const s = () => table([[c(2, "1")], fill(0), [twin, c(2, "4")]]);

    it("is off unless the house allows it", () => {
        expect(play(s(), 2, twin)).toBeNull();
    });

    it("lets the very same card come out of turn and plays on from there", () => {
        const after = play(s(), 2, twin, rules({ jumpIn: true }))!;
        expect(after.turn).toBe(0);
        expect(after.events).toContain("jump");
    });
});

describe("7-0", () => {
    const r = rules({ sevenZero: true });

    it("swaps hands on a seven", () => {
        const s = table([[c(0, "7"), c(2, "1")], fill(0), [c(2, "4"), c(2, "5"), c(2, "6")]]);
        expect(play(s, 0, c(0, "7"), r)).toBeNull();
        expect(play(s, 0, c(0, "7"), r, { target: 0 })).toBeNull();
        expect(play(s, 0, c(0, "7"), r, { target: 7 })).toBeNull();
        const after = play(s, 0, c(0, "7"), r, { target: 2 })!;
        expect(after.table.hands[0]).toHaveLength(3);
        expect(after.table.hands[2]).toEqual([c(2, "1")]);
        expect(after.exposed).toBeNull();
    });

    it("rotates every hand on a zero, the way play goes", () => {
        const s = table([[c(0, "0"), c(2, "1")], fill(0), [c(2, "4")]]);
        const after = play(s, 0, c(0, "0"), r)!;
        expect(after.table.hands).toEqual([[c(2, "4")], [c(2, "1")], fill(0)]);
    });
});

describe("the last card", () => {
    const s = () => table([[c(0, "1"), c(2, "1")], fill(0), fill(1)]);

    it("is safe when called before playing", () => {
        const called = act(s(), 0, "call")!;
        const after = play(called, 0, c(0, "1"))!;
        expect(after.exposed).toBeNull();
        expect(act(after, 1, "catch")).toBeNull();
    });

    it("can be caught until the next move, for two cards", () => {
        const after = play(s(), 0, c(0, "1"))!;
        expect(after.exposed).toBe(0);
        expect(act(after, 0, "catch")).toBeNull();
        const caught = act(after, 2, "catch")!;
        expect(counts(caught)).toEqual([3, 2, 2]);
        expect(act(caught, 1, "catch")).toBeNull();
        // The next move closes the window
        const moved = act(after, 1, "draw")!;
        expect(act(moved, 2, "catch")).toBeNull();
    });

    it("can still be called late, before somebody catches it", () => {
        const after = play(s(), 0, c(0, "1"))!;
        const late = act(after, 0, "call")!;
        expect(late.exposed).toBeNull();
        expect(act(late, 1, "catch")).toBeNull();
    });
});

describe("going out", () => {
    const last = () =>
        table([[c(0, "two")], [c(1, "9"), c(null, "wild")], [c(1, "skip")]]);

    it("scores what the others hold, after the last card's draw", () => {
        const after = play(last(), 0, c(0, "two"))!;
        expect(after.step).toBe("scored");
        expect(counts(after)).toEqual([0, 4, 1]);
        const drawn = after.table.hands[1]!.slice(2).reduce((sum, id) => {
            const { color, face } = DECK[id]!;
            return sum + (color === null ? 50 : face.length === 1 ? Number(face) : 20);
        }, 0);
        expect(after.points[0]).toBe(9 + 50 + 20 + drawn);
        expect(after.winner).toBeNull();
    });

    it("deals the next round keeping the points, up to 500", () => {
        const after = play(last(), 0, c(0, "two"))!;
        const next = act(after, 1, "next")!;
        expect(next).toMatchObject({ round: 2, step: "play", points: after.points });
        expect(counts(next)).toEqual([7, 7, 7]);
        const nearly = { ...last(), points: [490, 0, 0] };
        expect(play(nearly, 0, c(0, "two"))!.winner).toBe(0);
    });

    it("ends the match at once when it is a single round", () => {
        const after = play(last(), 0, c(0, "two"), rules({ scoring: "round" }))!;
        expect(after.winner).toBe(0);
        expect(act(after, 1, "next")).toBeNull();
    });
});

describe("playing on after a winner on points", () => {
    const house = rules({ finish: "ranking", scoring: "match" });

    it("places who reaches the target and deals the others on without them", () => {
        const s = table([[c(0, "9")], fill(0), fill(1)], { points: [499, 0, 0] });
        const scored = play(s, 0, c(0, "9"), house)!;
        expect(scored).toMatchObject({ step: "scored", winner: null, finished: [0] });
        const next = act(scored, 1, "next", house)!;
        expect(counts(next)).toEqual([0, 7, 7]);
        expect(next.turn).not.toBe(0);
        expect(next.table.draw.length + next.table.discard.length + 14).toBe(108);
    });

    it("ends once one seat is left, first first", () => {
        const s = table([[], [c(0, "9")], fill(1)], { points: [520, 499, 3], turn: 1, finished: [0] });
        expect(play(s, 1, c(0, "9"), house)).toMatchObject({ winner: 0, finished: [0, 1, 2] });
    });

    it("ends at the target where the house does not play on", () => {
        const s = table([[c(0, "9")], fill(0), fill(1)], { points: [499, 0, 0] });
        expect(play(s, 0, c(0, "9"), rules({ scoring: "match" }))!.winner).toBe(0);
    });
});
