/** Solitaire: legal moves, the stock, winning, undo and seeded deals. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import * as rules from "../../../../arcade/src/lib/party/solitaire/rules";
import { solve } from "../../../../arcade/src/lib/party/solitaire/solver";
import * as layout from "../../../../arcade/src/lib/party/solitaire/layout";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";

const S = 0;
const H = 13;
const D = 26;
const C = 39;

const table = (extra: Partial<layout.Layout> = {}): layout.Layout => ({
    stock: [],
    waste: [],
    found: [0, 0, 0, 0],
    down: Array.from({ length: 7 }, () => []),
    up: Array.from({ length: 7 }, () => []),
    ...extra
});

const columns = (...piles: number[][]) =>
    Array.from({ length: 7 }, (_, at) => piles[at] ?? []);

const play = (on: layout.Layout, from: number, to: number, count = 1, draw = 1) =>
    layout.play(on, { from, to, count }, draw);

describe("legal moves", () => {
    it("deals 28 cards to the columns and 24 to the stock, each once", () => {
        const dealt = rules.dealOf("a");
        expect(dealt.stock).toHaveLength(24);
        expect(dealt.down.map((pile) => pile.length)).toEqual([0, 1, 2, 3, 4, 5, 6]);
        const every = [...dealt.stock, ...dealt.down.flat(), ...dealt.up.flat()];
        expect(new Set(every).size).toBe(52);
    });

    it("builds columns down in alternating colors, kings only on empty ones", () => {
        const on = table({ up: columns([S + 6], [H + 5], [D + 12], [S + 5], [C + 12]) });
        expect(play(on, 7, 6)!.up[0]).toEqual([S + 6, H + 5]);
        expect(play(on, 9, 6)).toBeNull();
        expect(play(on, 8, 11)!.up[5]).toEqual([D + 12]);
        expect(play(on, 7, 11)).toBeNull();
    });

    it("moves a run, turning the card it uncovers", () => {
        const on = table({ up: columns([S + 6], [H + 7, S + 6 + C]), down: columns([], [D]) });
        const runs = table({ up: columns([H + 7], [S + 6, H + 5]), down: columns([], [D]) });
        const moved = play(runs, 7, 6, 2)!;
        expect(moved.up[0]).toEqual([H + 7, S + 6, H + 5]);
        expect(moved.up[1]).toEqual([D]);
        expect(moved.down[1]).toEqual([]);
        expect(play(on, 7, 6, 3)).toBeNull();
    });

    it("builds foundations up by suit, one card at a time", () => {
        const on = table({ up: columns([S], [S + 1], [H]), found: [0, 0, 0, 0] });
        expect(play(on, 7, 2)).toBeNull();
        const first = play(on, 6, 2)!;
        expect(first.found).toEqual([1, 0, 0, 0]);
        expect(play(first, 7, 2)!.found[0]).toBe(2);
        expect(play(on, 8, 2)).toBeNull();
        expect(play(on, 8, 3)!.found[1]).toBe(1);
        // Back down onto a column, never across to another foundation
        const red = table({ up: columns([H + 2]), found: [2, 0, 0, 0] });
        expect(play(red, 2, 6)!.found[0]).toBe(1);
        expect(play(red, 2, 3)).toBeNull();
    });

    it("turns one or three cards and recycles the waste in the same order", () => {
        const on = table({ stock: [1, 2, 3, 4] });
        const one = play(on, 0, 1)!;
        expect(one.waste).toEqual([4]);
        const three = play(on, 0, 1, 1, 3)!;
        expect(three.waste).toEqual([4, 3, 2]);
        const empty = play(three, 0, 1, 1, 3)!;
        expect(empty).toMatchObject({ stock: [], waste: [4, 3, 2, 1] });
        expect(play(empty, 0, 1, 1, 3)!.stock).toEqual([1, 2, 3, 4]);
        expect(play(table(), 0, 1)).toBeNull();
    });
});

describe("a game", () => {
    const now = 1000;
    const seated = (extra: Record<string, unknown> = {}) => {
        const set = { ...defaultRules("solitaire"), winnable: false, ...extra };
        const match = engine.createMatch("solitaire", { rules: set, seed: "game" });
        return engine.joinMatch(match, { id: "a", name: "a" }, now)!;
    };
    const act = (match: engine.Match, action: unknown, at = now) =>
        engine.act(match, { host: true, playerId: "a" }, actionSchema.parse(action), at);

    it("is a table of one, which starts as its player sits down", () => {
        expect(engine.maxPlayers(seated())).toBe(1);
        expect(seated().phase).toBe("playing");
    });

    it("never sends a face-down card", () => {
        const match = seated();
        const view = engine.viewFor(match, { host: true, playerId: "a" }, now);
        const hidden = match.solitaire!.layout.down[6]!;
        expect(view.solitaire!.down).toEqual([0, 1, 2, 3, 4, 5, 6]);
        expect(JSON.stringify(view)).not.toContain(JSON.stringify(hidden));
        expect(JSON.stringify(view)).not.toContain(JSON.stringify(match.solitaire!.layout.stock));
    });

    it("counts moves and time, and takes a move back", () => {
        const drawn = act(seated(), { type: "solitaire", do: "draw" })!;
        expect(drawn.solitaire).toMatchObject({ moves: 1, startedAt: now });
        const back = act(drawn, { type: "solitaire", do: "undo" })!;
        expect(back.solitaire!.layout).toEqual(seated().solitaire!.layout);
        expect(back.solitaire!.moves).toBe(2);
        expect(act(back, { type: "solitaire", do: "undo" })).toBeNull();
    });

    it("is won with the last card home, and then takes no more", () => {
        const match = seated();
        const almost = table({ found: [13, 13, 13, 12], up: columns([C + 12]) });
        const ready = { ...match, solitaire: { ...match.solitaire!, layout: almost } };
        const won = act(ready, { type: "solitaire", do: "move", from: 6, to: 5 }, 9000)!;
        expect(won).toMatchObject({ phase: "over", winner: 0 });
        expect(won.solitaire!.endedAt).toBe(9000);
        expect(act(won, { type: "solitaire", do: "undo" })).toBeNull();
    });

    it("finishes by itself once nothing is face down", () => {
        const match = seated();
        const open = table({ found: [12, 12, 12, 12], stock: [S + 12, H + 12], waste: [D + 12], up: columns([C + 12]) });
        const ready = { ...match, solitaire: { ...match.solitaire!, layout: open } };
        expect(act(ready, { type: "solitaire", do: "finish" })!.phase).toBe("over");
    });
});

describe("seeded deals", () => {
    it("are the same for the same seed and differ between seeds", () => {
        expect(rules.dealOf("x")).toEqual(rules.dealOf("x"));
        expect(rules.dealOf("x")).not.toEqual(rules.dealOf("y"));
    });

    it("give everybody the same daily deal", () => {
        const set = { ...defaultRules("solitaire"), daily: true, winnable: false };
        const day = Date.UTC(2027, 0, 1, 12);
        const one = rules.startSolitaire(set, "first", day);
        expect(rules.startSolitaire(set, "second", day + 3600_000).layout).toEqual(one.layout);
        expect(rules.startSolitaire(set, "first", day + 86_400_000).layout).not.toEqual(one.layout);
    });

    it("offer a deal that its own moves win, drawing one or three", () => {
        for (const draw of [1, 3])
            for (const seed of ["w1", "w2", "w3"]) {
                const dealt = rules.winnableDeal(seed, draw);
                expect(dealt.proven, `${seed}/${draw}`).toBe(true);
                const found = solve(dealt.layout, draw, 45_000);
                const end = found.moves!.reduce(
                    (current, move) => layout.play(current, move, draw)!,
                    dealt.layout
                );
                expect(layout.solved(end)).toBe(true);
                expect(rules.winnableDeal(seed, draw).layout).toEqual(dealt.layout);
            }
    }, 60_000);

    it("hints only legal moves", () => {
        let on = rules.dealOf("hints");
        for (let step = 0; step < 200; step++) {
            const move = layout.hint(on);
            if (!move) break;
            const next = layout.play(on, move, 3);
            expect(next).not.toBeNull();
            on = next!;
        }
    });
});
