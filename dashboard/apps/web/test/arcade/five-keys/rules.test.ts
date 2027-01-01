/** Five keys: marking, house rules, the daily word, what a seat is shown, the
 *  computer and what progress records. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { follow } from "../../../../arcade/src/lib/progress/round";
import * as rules from "../../../../arcade/src/lib/party/word/rules";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { seeded } from "../../../../arcade/src/lib/party/puzzle/seeded";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";

const NOW = Date.UTC(2030, 0, 15, 12);
const start = (more: Record<string, string | number | boolean> = {}, locale = "en-US") => {
    const house = parseRules("word", more)!;
    return rules.startWord(house, Number(house.players), 0, { seed: "s", now: NOW, locale });
};

const seated = (players: number, more: Record<string, string | boolean> = {}) => {
    let match = engine.createMatch("word", {
        rules: parseRules("word", { players, ...more })!,
        seed: "s"
    });
    for (let seat = 0; seat < players; seat++)
        match = engine.joinMatch(match, { id: String(seat), name: `P${seat}` }, NOW)!;
    return match;
};

const guess = (match: engine.Match, seat: number, word: string) =>
    engine.act(match, { host: false, playerId: String(seat) }, { type: "guess", word }, NOW);

describe("the word lists", () => {
    it.each(["en", "es"] as const)("%s: five letters each, none twice", (lang) => {
        const words = rules.WORDS[lang];
        const keys = rules.KEYBOARDS[lang].join("");
        expect(words.length).toBeGreaterThan(500);
        expect(new Set(words).size).toBe(words.length);
        const odd = words.filter((w) => w.length !== 5 || [...w].some((l) => !keys.includes(l)));
        expect(odd).toEqual([]);
    });
});

describe("marking", () => {
    it("marks a repeated letter no more often than the word holds it", () => {
        expect(rules.scoreGuess("abbey", "bobby")).toEqual([1, 0, 2, 0, 2]);
        expect(rules.scoreGuess("piano", "piano")).toEqual([2, 2, 2, 2, 2]);
        expect(rules.scoreGuess("metal", "eerie")).toEqual([0, 2, 0, 0, 0]);
    });

    it("refuses what the house rules do", () => {
        const marks = [rules.scoreGuess("piano", "metal")];
        const hard = { hard: true, listed: false };
        expect(rules.refusal("en", ["metal"], marks, "crown", hard)).toBe("hard");
        expect(rules.refusal("en", ["metal"], marks, "piano", hard)).toBeNull();
        expect(rules.refusal("en", ["metal"], marks, "metal", hard)).toBe("repeated");
        expect(rules.refusal("en", [], [], "zzzzz", { hard: false, listed: true })).toBe(
            "unlisted"
        );
        expect(rules.refusal("en", [], [], "abc", hard)).toBe("short");
    });

    it("takes the n with a tilde for Spanish only", () => {
        const typed = " NI\u00d1OS ";
        const word = "ni\u00f1os";
        expect(actionSchema.parse({ type: "guess", word: typed })).toEqual({ type: "guess", word });
        const free = { hard: false, listed: false };
        expect(rules.refusal("es", [], [], word, free)).toBeNull();
        expect(rules.refusal("en", [], [], word, free)).toBe("short");
    });
});

describe("the word of the day", () => {
    it("is the same for everybody, follows the reader's language and changes by day", () => {
        expect(start().answer).toBe(start({ players: 4 }).answer);
        expect(start().day).toBe("2030-01-15");
        expect(start({}, "es-ES").lang).toBe("es");
        expect(start({ language: "es" }).lang).toBe("es");
        expect(rules.dailyWord("en", "2030-01-15")).toBe(start().answer);
        const month = Array.from({ length: 28 }, (_, day) =>
            rules.dailyWord("en", `2030-02-${day + 1}`)
        );
        expect(new Set(month).size).toBeGreaterThan(20);
        expect(start({ daily: false }).day).toBeNull();
    });
});

describe("a match", () => {
    it("shows no answer and no rival's letters before the end", () => {
        let match = seated(2);
        match = guess(match, 1, "crane")!;
        const view = () => engine.viewFor(match, { host: false, playerId: "0" }, NOW).word!;
        expect(view().answer).toBeNull();
        expect(view().boards[1]!.guesses).toBeNull();
        expect(view().boards[1]!.scores).toHaveLength(1);
        match = guess(match, 0, match.word!.answer)!;
        expect(match.phase).toBe("over");
        expect(match.word!.winners).toEqual([0]);
        expect(view().boards[1]!.guesses).toEqual(["crane"]);
    });

    it("takes turns on one board and ends after six tries", () => {
        let match = seated(2, { mode: "coop", daily: false });
        expect(guess(match, 1, "crane")).toBeNull();
        const misses = rules.WORDS.en.filter((w) => w !== match.word!.answer).slice(0, 6);
        for (const [turn, word] of misses.entries()) match = guess(match, turn % 2, word)!;
        expect(match.word!.winners).toEqual([]);
        const actor = { host: true, playerId: "0" };
        const again = engine.act(match, actor, { type: "rematch" }, NOW)!;
        expect(again.word!.day).toBeNull();
    });

    it("records a daily word once, a loss as a loss and the score by tries", () => {
        const before = seated(1);
        const after = guess(before, 0, before.word!.answer)!;
        const round = () => ({ id: "r", startedAt: NOW, tally: new Map(), left: new Set<string>() });
        const seats = { accounts: new Map([["0", "u"]]), computers: new Map() };
        const [won] = follow(round(), before, after, seats, NOW).results;
        expect(won).toMatchObject({
            outcome: "win",
            score: 6,
            matchId: rules.dailyMatchId("en", "2030-01-15")
        });
        expect(won!.matchId).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/
        );
        expect(won!.events.sharp).toBe(1);
        let lost = before;
        for (const word of rules.WORDS.en.filter((w) => w !== before.word!.answer).slice(0, 6))
            lost = guess(lost, 0, word)!;
        expect(follow(round(), before, lost, seats, NOW).results[0]).toMatchObject({
            outcome: "loss",
            score: null
        });
    });

    it.each(["easy", "hard"] as const)("has an %s computer that only guesses as allowed", (level) => {
        let state = start({ players: 1, daily: false, hard: true });
        const random = seeded(level);
        while (!state.winners) {
            const word = rules.wordBot(state, 0, level, random)!;
            state = rules.makeGuess(state, 0, word)!;
            expect(state).not.toBeNull();
        }
    });

    it("shares a grid with no letters in it", () => {
        const board = {
            guesses: ["metal", "piano"],
            scores: [rules.scoreGuess("piano", "metal"), rules.scoreGuess("piano", "piano")]
        };
        expect(rules.shareText("Five Keys", board, "2030-01-15", true)).toBe(
            "Five Keys 2030-01-15 2/6\n\u25a1\u25a1\u25a1\u25a3\u25a1\n\u25a0\u25a0\u25a0\u25a0\u25a0"
        );
    });
});
