/** Mine scout: the deal, the flood, chords, the modes, what a seat is shown and
 *  the computer. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as board from "../../../../arcade/src/lib/party/mines/board";
import * as rules from "../../../../arcade/src/lib/party/mines/rules";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { seeded } from "../../../../arcade/src/lib/party/puzzle/seeded";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { computerAction } from "../../../../arcade/src/lib/party/computer";

const NOW = 1_000_000;
type Input = Record<string, string | number | boolean>;

const start = (more: Input = {}, seed = "s") => {
    const house = parseRules("mines", more)!;
    return rules.startMines(house, Number(house.players), 0, seed, NOW);
};

/** A 9 by 9 field with its mines where given. */
function laid(mines: number[], more: Input = {}): rules.MinesState {
    const state = start(more);
    const mine = Array.from({ length: 81 }, (_, cell) => mines.includes(cell));
    return { ...state, total: mines.length, mine };
}

const dig = (
    state: rules.MinesState,
    cell: number,
    what: rules.Dig = "open",
    seat = state.turn
) => rules.digMines(state, seat, cell, what, NOW)!;

describe("the deal", () => {
    it.each([false, true])("leaves the first dig and around it clear (hex %s)", (hex) => {
        const field = { width: 9, height: 9, hex };
        for (let seed = 0; seed < 100; seed++) {
            const at = (seed * 17) % 81;
            const { mine } = board.deal(field, 20, at, false, seeded(String(seed)));
            expect(mine.filter(Boolean)).toHaveLength(20);
            expect(mine[at]).toBe(false);
            expect(board.countAt(field, mine, at)).toBe(0);
        }
    });

    it("opens an area on the first dig", () => {
        for (let seed = 0; seed < 50; seed++) {
            const next = dig(start({ players: 1 }, String(seed)), seed % 81);
            expect(rules.minesView(next, 0, NOW).progress[0]).toBeGreaterThan(1);
        }
    });

    it("gives six neighbors to a hex cell, both ways round", () => {
        const table = board.neighbors({ width: 7, height: 7, hex: true });
        expect(table[24]).toHaveLength(6);
        for (const [cell, near] of table.entries())
            for (const each of near) expect(table[each]).toContain(cell);
    });

    it.each([
        ["beginner", false, 60],
        ["beginner", true, 60],
        ["intermediate", false, 25],
        ["intermediate", true, 25],
        ["expert", false, 12],
        ["expert", true, 12]
    ] as const)("needs no guess on %s fields (hex %s)", (difficulty, hex, seeds) => {
        const field = rules.fieldOf(parseRules("mines", { difficulty, hex })!);
        for (let seed = 0; seed < seeds; seed++) {
            const random = seeded(`${difficulty}${seed}`);
            const at = Math.floor(random() * field.width * field.height);
            const made = board.deal(field, field.mines, at, true, random);
            expect(made.solvable, `seed ${seed}`).toBe(true);
            expect(made.mine.filter(Boolean)).toHaveLength(field.mines);
            expect(board.solve(field, made.mine, at).solved, `seed ${seed}`).toBe(true);
        }
    });

    it("proves only what is true", () => {
        const field = { width: 9, height: 9, hex: false };
        for (let seed = 0; seed < 60; seed++) {
            const { mine } = board.deal(field, 18, 40, false, seeded(String(seed)));
            const tried = board.solve(field, mine, 40);
            for (const cell of tried.known) expect(mine[cell]).toBe(true);
            tried.numbers.forEach((count, cell) => count >= 0 && expect(mine[cell]).toBe(false));
        }
    });

    it("clamps a custom field to what can be dealt", () => {
        const house = { difficulty: "custom", width: 5, height: 5, mines: 200 };
        expect(rules.fieldOf(parseRules("mines", house)!).mines).toBe(7);
    });
});

describe("digging", () => {
    it("floods from a cell touching no mine, stopping at flags", () => {
        const wall = [4, 13, 22, 31, 40, 49, 58, 67, 76];
        const state = laid(wall, { players: 1 });
        const open = dig(state, 0).boards[0]!.open;
        expect(open.filter(Boolean)).toHaveLength(36);
        const flagged = dig(dig(state, 1, "mark"), 0);
        expect(flagged.boards[0]!.open[1]).toBe(false);
    });

    it("chords a number once its flags are placed", () => {
        const state = dig(laid([0, 80], { players: 1 }), 10);
        expect(rules.digMines(state, 0, 10, "chord", NOW)).toBeNull();
        const chorded = dig(dig(state, 0, "mark"), 10, "chord");
        expect(chorded.boards[0]!.open[1]).toBe(true);
        expect(chorded.boards[0]!.hit).toEqual([]);
    });

    it("chording on a wrong flag digs the mine", () => {
        const state = dig(dig(laid([0, 80], { players: 1 }), 10), 1, "mark");
        const chorded = dig(state, 10, "chord");
        expect(chorded.boards[0]!.hit).toEqual([0]);
        expect(chorded.winners).toEqual([]);
    });

    it("cycles flag and question, and refuses to dig a flag", () => {
        let state = dig(laid([0], { players: 1 }), 0, "mark");
        expect(state.marks[0]![0]).toBe(1);
        expect(rules.digMines(state, 0, 0, "open", NOW)).toBeNull();
        state = dig(state, 0, "mark");
        expect(state.marks[0]![0]).toBe(2);
        expect(dig(state, 0, "mark").marks[0]![0]).toBe(0);
        const plain = dig(laid([0], { players: 1, questions: false }), 0, "mark");
        expect(dig(plain, 0, "mark").marks[0]![0]).toBe(0);
    });

    it("ends on a mine, or costs one of three lives", () => {
        expect(dig(laid([0, 80]), 0).winners).toEqual([]);
        const spared = dig(laid([0, 80], { lives: "three" }), 0);
        expect(spared.winners).toBeNull();
        expect(rules.livesLeft(spared, 0)).toBe(2);
    });
});

describe("modes", () => {
    it("together shares the field and the flags", () => {
        const state = dig(laid([0, 80]), 0, "mark", 1);
        expect(rules.minesView(state, 0, NOW).marks[0]).toBe(1);
        expect(dig(state, 40, "open", 1).winners).toEqual([0, 1]);
    });

    it("a race starts everybody on the same opened field, won by the first to clear", () => {
        let state = start({ mode: "race" });
        expect(state.boards[0]!.open).toEqual(state.boards[1]!.open);
        expect(state.boards[0]!.open[rules.centerOf(state)]).toBe(true);
        for (let cell = 0; cell < 81 && !state.winners; cell++)
            if (!state.mine![cell] && !state.boards[1]!.open[cell])
                state = dig(state, cell, "open", 1);
        expect(state.winners).toEqual([1]);
    });

    it("a race goes to the one still standing", () => {
        const state = start({ mode: "race" });
        expect(dig(state, state.mine!.indexOf(true), "open", 0).winners).toEqual([1]);
    });

    it("a battle takes turns, scoring cells and charging mines", () => {
        const state = laid([4, 13, 22, 31, 40, 49, 58, 67, 76], { mode: "battle" });
        const first = dig(state, 0);
        expect(first.points).toEqual([36, 0]);
        expect(first.turn).toBe(1);
        expect(rules.digMines(first, 0, 5, "open", NOW)).toBeNull();
        const boom = dig(first, 4);
        expect(boom.points).toEqual([36, -rules.MINE_PENALTY]);
        expect(boom.winners).toBeNull();
        const done = dig(boom, 8);
        expect(done.points).toEqual([72, -rules.MINE_PENALTY]);
        expect(done.winners).toEqual([0]);
    });

    it("keeps a battle flag private", () => {
        const state = dig(laid([0], { mode: "battle" }), 3, "mark", 1);
        expect(rules.minesView(state, 0, NOW).marks[3]).toBe(0);
        expect(rules.minesView(state, 1, NOW).marks[3]).toBe(1);
    });
});

describe("what a seat is shown", () => {
    it("holds no mine before the end", () => {
        const state = dig(laid([0, 80], { lives: "three" }), 10);
        const view = rules.minesView(state, 0, NOW);
        expect(view.cells[0]).toBe(rules.SHUT);
        expect(view.cells).not.toContain(rules.MINE);
        expect(JSON.stringify(view)).not.toMatch(/"mine"|seed|true,true/);
        const over = rules.minesView(dig(laid([0, 80]), 0), 0, NOW);
        expect(over.cells[80]).toBe(rules.MINE);
    });

    it("shows a watcher of a race no field", () => {
        expect(rules.minesView(start({ mode: "race" }), null, NOW).cells).toEqual([]);
    });
});

describe("the computer", () => {
    function seated(more: Input, seed: string) {
        const house = parseRules("mines", more)!;
        let match = engine.createMatch("mines", { rules: house, seed });
        for (let seat = 0; seat < Number(house.players); seat++)
            match = engine.joinMatch(match, { id: String(seat), name: `P${seat}` }, NOW)!;
        return match;
    }

    it.each(["race", "battle"])("plays legal moves to the end of a %s", (mode) => {
        for (const level of ["easy", "hard"] as const)
            for (let game = 0; game < 10; game++) {
                let match = seated({ mode, hex: game % 2 === 1 }, `b${game}`);
                for (let step = 0; step < 400 && match.phase === "playing"; step++) {
                    const seat = mode === "battle" ? match.mines!.turn : step % 2;
                    const action = computerAction(match, seat, level);
                    if (!action) continue;
                    expect(actionSchema.safeParse(action).success).toBe(true);
                    const actor = { host: false, playerId: String(seat) };
                    const next = engine.act(match, actor, action, NOW);
                    expect(next).not.toBeNull();
                    match = next!;
                }
                expect(match.phase).toBe("over");
            }
    });

    it("as a team mate never digs a mine, and waits to be started", () => {
        let match = seated({}, "coop");
        expect(computerAction(match, 1, "hard")).toBeNull();
        const human = { host: false, playerId: "0" };
        match = engine.act(match, human, { type: "dig", cell: 40, do: "open" }, NOW)!;
        for (let step = 0; step < 200; step++) {
            const action = computerAction(match, 1, "easy");
            if (!action) break;
            match = engine.act(match, { host: false, playerId: "1" }, action, NOW)!;
        }
        expect(match.mines!.boards[0]!.hit).toEqual([]);
    });
});
