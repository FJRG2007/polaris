/** The level path: its rules, its stars, and how a level is lost. */

import { describe, expect, it } from "vitest";
import * as memory from "../../../../arcade/src/lib/party/memory/rules";
import { defaultRules } from "../../../../arcade/src/lib/party/house-rules";
import {
    LEVEL_COUNT,
    levelOpen,
    levelRules,
    levelStars
} from "../../../../arcade/src/lib/party/memory/levels";

const start = (level: number) =>
    memory.startMemory(defaultRules("memory"), 1, 0, "test", 0, level);

const pairsOf = (state: memory.MemoryState) => {
    const deck = state.boards[0]!.deck;
    return [...new Set(deck)].map(
        (face) => deck.flatMap((each, card) => (each === face ? [card] : [])) as [number, number]
    );
};

describe("the level path", () => {
    it("has a fair set of rules for every level, more pairs first", () => {
        let pairs = 0;
        for (let level = 1; level <= LEVEL_COUNT; level++) {
            const rules = levelRules(level)!;
            const count = (rules.cols * rules.rows) / 2;
            expect(Number.isInteger(count) && count <= memory.FACES).toBe(true);
            expect(start(level).boards[0]!.deck).toHaveLength(count * 2);
            // A clear at the two or three star marks is within the limits
            expect(levelStars(rules, rules.three.moves, rules.three.ms)).toBe(3);
            expect(levelStars(rules, rules.two.moves, rules.two.ms)).toBe(2);
            if (level <= 8) expect(count).toBeGreaterThanOrEqual(pairs);
            pairs = count;
        }
        for (const none of [0, LEVEL_COUNT + 1, 1.5]) expect(levelRules(none)).toBeNull();
        expect(levelRules(1)).toMatchObject({ moveLimit: null, timeLimitMs: null });
        expect(levelRules(LEVEL_COUNT)!.shuffleEvery).not.toBeNull();
    });

    it("gives no star past a limit and one for any clear inside it", () => {
        const rules = levelRules(17)!;
        expect(levelStars(rules, rules.moveLimit! + 1, 1000)).toBe(0);
        expect(levelStars(rules, rules.moveLimit!, rules.timeLimitMs! + 1)).toBe(0);
        expect(levelStars(rules, rules.moveLimit!, rules.timeLimitMs!)).toBe(1);
    });

    it("opens a level by clearing the one before", () => {
        expect(levelOpen({}, 1)).toBe(true);
        expect(levelOpen({}, 2)).toBe(false);
        expect(levelOpen({ 1: 1 }, 2)).toBe(true);
        expect(levelOpen({ 1: 1 }, 3)).toBe(false);
    });

    it("is lost when the moves or the time run out", () => {
        let state = start(9);
        const [first, second] = pairsOf(state);
        for (let move = 0; move < levelRules(9)!.moveLimit!; move++) {
            state = memory.flipCard(state, 0, first![0], 1)!;
            state = memory.flipCard(state, 0, second![0], 1)!;
        }
        expect(state.winners).toEqual([]);
        expect(memory.flipCard(state, 0, first![1], 1)).toBeNull();

        const opened = memory.flipCard(start(17), 0, 0, 1000)!;
        const limit = levelRules(17)!.timeLimitMs!;
        const late = memory.flipCard(opened, 0, 1, 1000 + limit + 1)!;
        expect(late.winners).toEqual([]);
        expect(late.endedAt! - late.startedAt!).toBe(limit);
    });

    it("moves the cards still down after enough pairs on a shuffling level", () => {
        let state = start(25);
        const before = state.boards[0]!.deck;
        for (const [a, b] of pairsOf(state).slice(0, levelRules(25)!.shuffleEvery!)) {
            state = memory.flipCard(state, 0, a, 1, () => 0)!;
            state = memory.flipCard(state, 0, b, 1, () => 0)!;
        }
        const board = state.boards[0]!;
        expect(board.seen).toEqual([]);
        expect(board.deck).not.toEqual(before);
        expect([...board.deck].sort()).toEqual([...before].sort());
    });
});
