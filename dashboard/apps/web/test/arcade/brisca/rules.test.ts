import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as deck from "../../../../arcade/src/lib/party/cards/spanish";
import * as brisca from "../../../../arcade/src/lib/party/brisca/game";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { TUTORIALS } from "../../../../arcade/src/lib/party/tutorials";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { defaultRules, parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { attempt, openStep } from "../../../../arcade/src/screens/kit/party/tutorial-engine";

const [COINS, CUPS, SWORDS] = [0, 1, 2];
const card = deck.cardOf;
const rules = (extra: Record<string, unknown> = {}) => parseRules("brisca", extra)!;

function seated(seats: 2 | 4, computers = true) {
    let match = engine.createMatch("brisca", { rules: rules({ players: String(seats) }) });
    for (let seat = 0; seat < seats; seat++)
        match = engine.joinMatch(match, {
            id: String(seat),
            name: `P${seat}`,
            computer: computers
        })!;
    return match;
}

/** A deal as dealt, with what a test needs laid over it. */
const state = (over: Partial<brisca.BriscaState>): brisca.BriscaState => ({
    ...brisca.startDeal(2, 0),
    trump: card(CUPS, 4),
    ...over
});

describe("tricks", () => {
    const winner = (cards: number[]) =>
        brisca.leading(
            cards.map((held, seat) => ({ seat, card: held })),
            CUPS
        )!.seat;

    it("goes to the highest of the suit led without a trump", () => {
        expect(winner([card(COINS, 12), card(COINS, 3)])).toBe(1);
        expect(winner([card(COINS, 3), card(COINS, 1)])).toBe(1);
        expect(winner([card(COINS, 2), card(SWORDS, 1)])).toBe(0);
    });

    it("goes to the highest trump with one", () => {
        expect(winner([card(COINS, 1), card(CUPS, 2)])).toBe(1);
        expect(winner([card(CUPS, 12), card(CUPS, 3), card(COINS, 1), card(CUPS, 7)])).toBe(1);
    });
});

describe("scoring", () => {
    it("adds up to 120 over the deck", () => {
        const total = deck.spanishDeck().reduce((sum, each) => sum + brisca.pointsOf(each), 0);
        expect(total).toBe(brisca.TOTAL_POINTS);
    });

    it.each([2, 4] as const)("shares all 120 in a deal of %i", (seats) => {
        let match = seated(seats);
        for (let turn = 0; turn < 60 && match.phase === "playing"; turn++) {
            const action = computerAction(match, match.brisca!.turn, "hard")!;
            expect(actionSchema.safeParse(action).success).toBe(true);
            const actor = { host: false, playerId: String(match.brisca!.turn) };
            match = engine.act(match, actor, action, 0)!;
            expect(match).not.toBeNull();
        }
        expect(match.phase).toBe("over");
        const { points, winner, winners } = match.brisca!;
        expect(points[0] + points[1]).toBe(120);
        if (winner === "draw") expect(points).toEqual([60, 60]);
        else {
            expect(points[winner as number]).toBeGreaterThan(60);
            // A pair wins together
            expect(winners).toEqual(seats === 4 ? [winner, (winner as number) + 2] : [winner]);
        }
    });

    it("counts a partner's trick for the pair", () => {
        const hands = [[card(COINS, 2)], [card(COINS, 4)], [card(COINS, 1)], [card(COINS, 5)]];
        let held = state({ hands, draw: [], turn: 0 });
        for (let seat = 0; seat < 4; seat++)
            held = brisca.actBrisca(
                held,
                seat,
                { do: "play", card: hands[seat]![0]! },
                rules({ players: "4" })
            )!;
        expect(held.points).toEqual([11, 0]);
        expect(held.winners).toEqual([0, 2]);
    });

    it("plays a best of three until a side has two hands", () => {
        const three = rules({ deals: "three" });
        const last = (deals: [number, number]) =>
            brisca.actBrisca(
                state({
                    hands: [[card(COINS, 1)], [card(COINS, 2)]],
                    draw: [],
                    turn: 0,
                    deals,
                    trick: []
                }),
                0,
                { do: "play", card: card(COINS, 1) },
                three
            )!;
        const answer = (held: brisca.BriscaState) =>
            brisca.actBrisca(held, 1, { do: "play", card: card(COINS, 2) }, three)!;
        const first = answer(last([0, 0]));
        expect(first.winner).toBeNull();
        expect(first.deals).toEqual([1, 0]);
        expect(brisca.actBrisca(first, 0, { do: "next" }, three)!.hands[0]).toHaveLength(3);
        expect(answer(last([1, 0])).winner).toBe(0);
    });
});

describe("house rules", () => {
    const after = (trump: number, held: number, tricks: [number, number] = [1, 0]) =>
        state({ trump, hands: [[held], []], tricks, turn: 0, draw: [trump, 1] });

    it("trades the seven for a trump worth points, the two for a low one", () => {
        const on = rules({ exchange: true });
        const high = after(card(CUPS, 1), card(CUPS, 7));
        const swapped = brisca.actBrisca(high, 0, { do: "swap" }, on)!;
        expect(swapped.trump).toBe(card(CUPS, 7));
        expect(swapped.hands[0]).toEqual([card(CUPS, 1)]);
        expect(swapped.draw[0]).toBe(card(CUPS, 7));
        const low = after(card(CUPS, 5), card(CUPS, 2));
        expect(brisca.briscaOptions(low, 0, on).swap).toBe(card(CUPS, 2));
        // Not with the rule off, nor before a trick is won
        expect(brisca.actBrisca(high, 0, { do: "swap" }, rules())).toBeNull();
        const early = after(card(CUPS, 1), card(CUPS, 7), [0, 1]);
        expect(brisca.actBrisca(early, 0, { do: "swap" }, on)).toBeNull();
    });

    it("sings king and knight once, only where songs are on", () => {
        const held = state({
            hands: [[card(CUPS, 11), card(CUPS, 12)], []],
            tricks: [1, 0],
            turn: 0
        });
        expect(brisca.actBrisca(held, 0, { do: "sing", color: CUPS }, rules())).toBeNull();
        const on = rules({ songs: true });
        const sung = brisca.actBrisca(held, 0, { do: "sing", color: CUPS }, on)!;
        expect(sung.points).toEqual([40, 0]);
        expect(brisca.actBrisca(sung, 0, { do: "sing", color: CUPS }, on)).toBeNull();
    });
});

describe("what leaves the server", () => {
    it("sends a seat its own hand and never another's nor the stock", () => {
        const match = seated(4, false);
        for (let seat = 0; seat < 4; seat++) {
            const view = engine.viewFor(match, { host: false, playerId: String(seat) }, 0);
            expect(view.brisca!.hand).toEqual(match.brisca!.hands[seat]);
            expect(view.brisca).not.toHaveProperty("hands");
            expect(view.brisca).not.toHaveProperty("draw");
            expect(JSON.stringify(view)).not.toContain("seed");
        }
        const tv = engine.viewFor(match, { host: true, playerId: null }, 0);
        expect(tv.brisca!.hand).toEqual([]);
        expect(tv.brisca!.options.playable).toEqual([]);
    });

    it("refuses a card out of turn or not held", () => {
        const match = seated(2, false);
        const { hands, turn } = match.brisca!;
        const other = 1 - turn;
        const play = (seat: number, held: number) =>
            engine.act(
                match,
                { host: false, playerId: String(seat) },
                { type: "card", do: "play", card: held },
                0
            );
        expect(play(other, hands[other]![0]!)).toBeNull();
        expect(play(turn, hands[other]![0]!)).toBeNull();
    });
});

describe("the computer and the tutorial", () => {
    it.each(["easy", "hard"] as const)("plays only legal moves when %s", (level) => {
        for (let game = 0; game < 25; game++) {
            let match = seated(game % 2 ? 4 : 2);
            match = { ...match, rules: rules({ ...match.rules, songs: true, exchange: true }) };
            for (let turn = 0; turn < 80 && match.phase === "playing"; turn++) {
                const seat = match.brisca!.turn;
                const action = computerAction(match, seat, level)!;
                const next = engine.act(match, { host: false, playerId: String(seat) }, action, 0);
                expect(next, JSON.stringify(action)).not.toBeNull();
                match = next!;
            }
            expect(match.phase).toBe("over");
        }
    });

    it("takes each tutorial step's move", () => {
        const text = { you: "You", rival: "Computer", quiz: { title: "", questions: [] } };
        TUTORIALS.brisca!.forEach((step, index) => {
            const opened = openStep(TUTORIALS.brisca!, index, text, 0);
            expect(attempt(opened, step, step.move).done, step.id).toBe(true);
        });
        expect(defaultRules("brisca")).toMatchObject({ songs: false, exchange: false });
    });
});
