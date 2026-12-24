import { describe, expect, it } from "vitest";
import { HISTORY_KEEP_MS, HISTORY_MAX, parseHistory, pruneHistory, questionAndAnswer, recordCalculation, searchHistory } from "@/shared/calculator-history";

const NOW = Date.UTC(2026, 11, 8);
const DAY = 24 * 60 * 60 * 1000;

describe("the calculator history", () => {
    it("adds a calculation on top and moves a repeat up instead of listing it twice", () => {
        const first = recordCalculation([], " 2+3 ", "5", NOW - 2000);
        const second = recordCalculation(first, "4*4", "16", NOW - 1000);
        const again = recordCalculation(second, "2+3", "5", NOW);
        expect(again.map((entry) => entry.question)).toEqual(["2+3", "4*4"]);
        expect(again[0]?.at).toBe(NOW);
    });

    it("ignores an empty question or answer", () => {
        expect(recordCalculation([], "  ", "5", NOW)).toEqual([]);
        expect(recordCalculation([], "2+3", " ", NOW)).toEqual([]);
    });

    it("keeps three months and drops what is older or from the future", () => {
        const entries = [
            { question: "a", answer: "1", at: NOW - 89 * DAY },
            { question: "b", answer: "2", at: NOW - HISTORY_KEEP_MS },
            { question: "c", answer: "3", at: NOW + DAY }
        ];
        expect(pruneHistory(entries, NOW).map((entry) => entry.question)).toEqual(["a"]);
    });

    it("is bounded", () => {
        let kept = recordCalculation([], "q0", "0", NOW - 1000);
        for (let i = 1; i < HISTORY_MAX + 50; i++) kept = recordCalculation(kept, `q${i}`, String(i), NOW - 1000 + i);
        expect(kept).toHaveLength(HISTORY_MAX);
        expect(kept[0]?.question).toBe(`q${HISTORY_MAX + 49}`);
    });

    it("reads stored text safely", () => {
        expect(parseHistory(null, NOW)).toEqual([]);
        expect(parseHistory("not json", NOW)).toEqual([]);
        expect(parseHistory("{\"a\":1}", NOW)).toEqual([]);
        const raw = JSON.stringify([{ question: "2+3", answer: "5", at: NOW - 1 }, { question: 4 }, null]);
        expect(parseHistory(raw, NOW)).toEqual([{ question: "2+3", answer: "5", at: NOW - 1 }]);
    });

    it("searches both the question and the answer", () => {
        const entries = [
            { question: "2+3", answer: "5", at: 2 },
            { question: "5 km to mi", answer: "3.10686", at: 1 }
        ];
        expect(searchHistory(entries, "KM")).toHaveLength(1);
        expect(searchHistory(entries, "5")).toHaveLength(2);
        expect(searchHistory(entries, "  ")).toHaveLength(2);
    });

    it("writes the question and answer on one line", () => {
        expect(questionAndAnswer(" 2+3 ", " 5 ")).toBe("2+3 = 5");
    });
});
