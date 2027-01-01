/** Sudoku: the deal, its difficulty, the daily seed, the moves, the modes, what
 *  a seat is shown and the computer. */

import { describe, expect, it } from "vitest";
import { endEvents } from "../../../../arcade/src/lib/progress/events";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as rules from "../../../../arcade/src/lib/party/sudoku/rules";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { seeded } from "../../../../arcade/src/lib/party/puzzle/seeded";
import * as deal from "../../../../arcade/src/lib/party/sudoku/generator";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { closeMatch, openMatch, watchMatch } from "../../../../arcade/src/lib/party/match-store";

const NOW = Date.UTC(2027, 0, 1, 12);
type Input = Record<string, string | number | boolean>;

const start = (more: Input = {}, seed = "s", now = NOW) => {
    const house = parseRules("sudoku", more)!;
    return rules.startSudoku(house, Number(house.players), seed, now);
};

const empties = (state: rules.SudokuState) =>
    state.givens.flatMap((value, cell) => (value ? [] : [cell]));

const fill = (state: rules.SudokuState, cell: number, digit: number, seat = 0) =>
    rules.playSudoku(state, seat, { type: "fill", cell, digit }, NOW + 1000);

const wrongDigit = (state: rules.SudokuState, cell: number) => (state.solution[cell]! % 9) + 1;

/** A match of two, as the engine runs it. */
const table = (more: Input = {}) => {
    let match = engine.createMatch("sudoku", {
        rules: parseRules("sudoku", more)!,
        seed: "t"
    });
    match = engine.joinMatch(match, { id: "a", name: "Ana" }, NOW)!;
    return engine.joinMatch(match, { id: "b", name: "Ben" }, NOW)!;
};

describe("the deal", () => {
    for (const difficulty of deal.DIFFICULTIES)
        it(`has one solution and the ${difficulty} techniques`, () => {
            for (const seed of ["1", "2", "3", "4", "5"]) {
                const { givens, solution, grade } = deal.generate(seed, difficulty);
                expect(deal.countSolutions(givens)).toBe(1);
                expect(deal.countSolutions(solution)).toBe(1);
                expect(givens.every((value, cell) => !value || value === solution[cell])).toBe(
                    true
                );
                const clues = givens.filter(Boolean).length;
                const want = { easy: 1, medium: 1, hard: 2, expert: 3 }[difficulty];
                expect(grade).toBe(want);
                expect(deal.gradeOf(givens)).toBe(want);
                if (difficulty === "easy") expect(clues).toBeGreaterThanOrEqual(deal.EASY_CLUES);
                if (difficulty === "medium") expect(clues).toBeLessThanOrEqual(deal.MEDIUM_CLUES);
            }
        });

    it("is the same for one seed and differs between seeds", () => {
        expect(deal.generate("a", "medium")).toEqual(deal.generate("a", "medium"));
        expect(deal.generate("a", "medium").givens).not.toEqual(
            deal.generate("b", "medium").givens
        );
    });

    it("counts more than one solution, and none for a repeated digit", () => {
        expect(deal.countSolutions(new Array<number>(81).fill(0))).toBe(2);
        const twice = new Array<number>(81).fill(0);
        twice[0] = twice[1] = 5;
        expect(deal.countSolutions(twice)).toBe(0);
    });

    it("gives everyone the same daily grid for a day, whatever their seed", () => {
        const one = start({ daily: true, players: 1 }, "x", NOW);
        const two = start({ daily: true, players: 1 }, "y", NOW + 60_000);
        expect(one.givens).toEqual(two.givens);
        expect(start({ daily: true, players: 1 }, "x", NOW + 86_400_000).givens).not.toEqual(
            one.givens
        );
    });
});

describe("playing", () => {
    it("never changes a clue and counts a wrong digit", () => {
        const state = start({ players: 1 });
        const given = state.givens.findIndex(Boolean);
        expect(fill(state, given, 1)).toBeNull();
        const cell = empties(state)[0]!;
        const next = fill(state, cell, wrongDigit(state, cell))!;
        expect(next.mistakes).toEqual([1]);
        expect(rules.sudokuView(next, 0, NOW).wrong).toEqual([cell]);
        const right = fill(next, cell, state.solution[cell]!)!;
        expect(right.mistakes).toEqual([1]);
        // A digit proven right stays
        expect(fill(right, cell, 0)).toBeNull();
    });

    it("says nothing about mistakes where they are off", () => {
        const state = start({ players: 1, mistakes: "off" });
        const cell = empties(state)[0]!;
        const next = fill(state, cell, wrongDigit(state, cell))!;
        expect(next.mistakes).toEqual([0]);
        expect(rules.sudokuView(next, 0, NOW).wrong).toEqual([]);
        expect(fill(next, cell, 0)).not.toBeNull();
    });

    it("pencils notes, clears them as digits rule them out and undoes both", () => {
        const state = start({ players: 1 });
        const cell = empties(state)[0]!;
        const peer = deal.PEERS[cell]!.find((each) => !state.givens[each])!;
        const digit = state.solution[cell]!;
        const noted = rules.playSudoku(
            state,
            0,
            { type: "fill", cell: peer, digit, note: true },
            NOW
        )!;
        expect(noted.boards[0]!.notes[peer]).toBe(1 << digit);
        const set = fill(noted, cell, digit)!;
        expect(set.boards[0]!.notes[peer]).toBe(0);
        const back = rules.playSudoku(set, 0, { type: "undo" }, NOW)!;
        expect(back.boards[0]!.values[cell]).toBe(0);
        expect(back.boards[0]!.notes[peer]).toBe(1 << digit);
        const clean = rules.playSudoku(back, 0, { type: "undo" }, NOW)!;
        expect(clean.boards[0]!.notes[peer]).toBe(0);
        expect(rules.playSudoku(clean, 0, { type: "undo" }, NOW)).toBeNull();
    });

    it("hints the picked cell, else the next one logic reaches", () => {
        const state = start({ players: 1 });
        const cell = empties(state).at(-1)!;
        const picked = rules.playSudoku(state, 0, { type: "hint", cell }, NOW)!;
        expect(picked.boards[0]!.values[cell]).toBe(state.solution[cell]);
        const free = rules.playSudoku(picked, 0, { type: "hint" }, NOW)!;
        expect(free.hints).toEqual([2]);
        const view = rules.sudokuView(free, 0, NOW);
        expect(view.progress[0]).toBe(2);
    });

    it("is solved alone and ends the match once", () => {
        let state = start({ players: 1 });
        for (const cell of empties(state)) state = fill(state, cell, state.solution[cell]!)!;
        expect(state.winners).toEqual([0]);
        expect(state.endedAt).toBe(NOW + 1000);
        expect(rules.playSudoku(state, 0, { type: "undo" }, NOW)).toBeNull();
    });

    it("shares one board together and keeps one a seat in a race", () => {
        const coop = start({ players: 2 });
        const cell = empties(coop)[0]!;
        const shared = fill(coop, cell, coop.solution[cell]!, 1)!;
        expect(rules.sudokuView(shared, 0, NOW).values[cell]).toBe(coop.solution[cell]);

        let race = start({ players: 2, mode: "race" });
        expect(rules.playSudoku(race, 0, { type: "hint" }, NOW)).toBeNull();
        for (const each of empties(race)) race = fill(race, each, race.solution[each]!, 1)!;
        expect(race.winners).toEqual([1]);
        const loser = rules.sudokuView(race, 0, NOW);
        expect(loser.values[empties(race)[0]!]).toBe(0);
        // Somebody only watching a race sees no board at all
        expect(rules.sudokuView(race, null, NOW).values).toEqual([]);
    });

    it("never sends the solution", () => {
        const view = rules.sudokuView(start(), 0, NOW) as unknown as Record<string, unknown>;
        expect(view.solution).toBeUndefined();
    });
});

describe("the match", () => {
    it("checks every move against the schema and the rules", () => {
        for (const bad of [
            { type: "fill", cell: 81, digit: 1 },
            { type: "fill", cell: 0, digit: 10 },
            { type: "fill", cell: 0, digit: 1, extra: true },
            { type: "hint", cell: -1 },
            { type: "undo", cell: 1 }
        ])
            expect(actionSchema.safeParse(bad).success).toBe(false);
        const match = table();
        const stranger = { host: false, playerId: "zed" };
        const cell = empties(match.sudoku!)[0]!;
        expect(engine.act(match, stranger, { type: "fill", cell, digit: 1 }, NOW)).toBeNull();
        expect(engine.act(match, stranger, { type: "roll" }, NOW)).toBeNull();
    });

    it("is raced to the end by the computer, and only one wins", () => {
        let match = table({ mode: "race", difficulty: "expert" });
        for (let turn = 0; turn < 200 && match.phase === "playing"; turn++) {
            const action = computerAction(match, turn % 2, "hard")!;
            expect(actionSchema.safeParse(action).success).toBe(true);
            const actor = { host: false, playerId: turn % 2 ? "b" : "a" };
            match = engine.act(match, actor, action, NOW)!;
        }
        expect(match.phase).toBe("over");
        expect(match.sudoku!.winners).toHaveLength(1);
        expect(match.players.reduce((sum, each) => sum + each.score, 0)).toBe(1);
    });

    it("has an easy team mate that only does what logic proves", () => {
        const state = start({ players: 2, difficulty: "expert" });
        const random = seeded("bot");
        let current = state;
        for (;;) {
            const move = rules.sudokuBot(current, 1, "easy", random);
            if (!move || move.type !== "fill") break;
            expect(move.digit).toBe(current.solution[move.cell]);
            current = rules.playSudoku(current, 1, move, NOW)!;
        }
        expect(current.winners).toBeNull();
        expect(current.mistakes).toEqual([0, 0]);
    });
});

describe("who a solved grid counts for", () => {
    const solveAs = (seatOf: (index: number) => number) => {
        let match = table({ mode: "coop", difficulty: "expert" });
        for (const [index, cell] of empties(match.sudoku!).entries()) {
            const playerId = seatOf(index) ? "b" : "a";
            const digit = match.sudoku!.solution[cell]!;
            match = engine.act(
                match,
                { host: false, playerId },
                { type: "fill", cell, digit },
                NOW
            )!;
        }
        const found: string[] = [];
        endEvents(match, new Map(), (id, name) => void found.push(`${id} ${name}`));
        expect(match.sudoku!.winners).toEqual([0, 1]);
        return found;
    };

    it("is every team mate that did a fair part of it", () => {
        const both = ["a clean-grid", "a expert-grid", "b clean-grid", "b expert-grid"];
        expect(solveAs((index) => index % 2)).toEqual(both);
        expect(solveAs(() => 1)).toEqual(["b clean-grid", "b expert-grid"]);
        expect(solveAs((index) => (index ? 1 : 0))).toEqual(["b clean-grid", "b expert-grid"]);
    });

    it("follows an undo back to whoever wrote the digit before", () => {
        const state = start({ players: 2, mistakes: "off" });
        const cell = empties(state)[0]!;
        const second = fill(fill(state, cell, 1, 0)!, cell, 2, 1)!;
        expect(second.boards[0]!.by[cell]).toBe(1);
        const undone = rules.playSudoku(second, 0, { type: "undo" }, NOW)!;
        expect(undone.boards[0]!.by[cell]).toBe(0);
    });
});

describe("a match the server holds", () => {
    it("fills every other seat with the computer, past the first", () => {
        const opened = openMatch({
            kind: "sudoku",
            ownerId: "owner",
            quiz: null,
            guests: false,
            playAs: "Ana",
            rules: parseRules("sudoku", { players: 3, mode: "race" })!,
            computer: { level: "easy", name: "Computer" },
            record: async () => {}
        })!;
        const views: engine.MatchView[] = [];
        const stop = watchMatch(
            opened.code,
            opened.token,
            (event) => {
                if (event.type === "view") views.push(event.view);
            },
            () => {}
        );
        expect(views[0]!.phase).toBe("playing");
        expect(views[0]!.players).toHaveLength(3);
        stop?.();
        closeMatch(opened.code, opened.token);
    });
});
