/** Five keys: marking, house rules, the daily word, what a seat is shown, the
 *  computer and what progress records. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { follow } from "../../../../arcade/src/lib/progress/round";
import * as rules from "../../../../arcade/src/lib/party/word/rules";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { dayOf, seeded } from "../../../../arcade/src/lib/party/puzzle/seeded";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";

const NOW = Date.UTC(2030, 0, 15, 12);
const start = (more: Record<string, string | number | boolean> = {}, locale = "en-US") => {
    const house = parseRules("word", more)!;
    return rules.startWord(house, Number(house.players), 0, { seed: "s", locale });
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
    it("is the same for everybody, per language, and changes by day", () => {
        expect(rules.dailyWord("en", "2030-01-15")).toBe(rules.dailyWord("en", "2030-01-15"));
        expect(start({}, "es-ES").lang).toBe("es");
        expect(start({ language: "es" }).lang).toBe("es");
        const month = Array.from({ length: 28 }, (_, day) =>
            rules.dailyWord("en", `2030-02-${day + 1}`)
        );
        expect(new Set(month).size).toBeGreaterThan(20);
    });

    it("turns over at midnight UTC", () => {
        expect(dayOf(Date.UTC(2030, 0, 15, 23, 59, 59))).toBe("2030-01-15");
        expect(dayOf(Date.UTC(2030, 0, 16))).toBe("2030-01-16");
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
        let match = seated(2, { mode: "coop" });
        expect(guess(match, 1, "crane")).toBeNull();
        const misses = rules.WORDS.en.filter((w) => w !== match.word!.answer).slice(0, 6);
        for (const [turn, word] of misses.entries()) match = guess(match, turn % 2, word)!;
        expect(match.word!.winners).toEqual([]);
        const actor = { host: true, playerId: "0" };
        const again = engine.act(match, actor, { type: "rematch" }, NOW)!;
        expect(again.word!.winners).toBeNull();
    });

    it("scores nothing for practice alone, and scores a race", () => {
        const round = () => ({ id: "r", startedAt: NOW, tally: new Map(), left: new Set<string>() });
        const solo = seated(1);
        const done = guess(solo, 0, solo.word!.answer)!;
        const alone = { accounts: new Map([["0", "u"]]), computers: new Map() };
        expect(follow(round(), solo, done, alone, NOW).results).toEqual([]);
        const pair = seated(2);
        const won = guess(pair, 0, pair.word!.answer)!;
        const both = {
            accounts: new Map([
                ["0", "u"],
                ["1", "v"]
            ]),
            computers: new Map()
        };
        const [first] = follow(round(), pair, won, both, NOW).results;
        expect(first).toMatchObject({ outcome: "win", score: 6, matchId: "r" });
        expect(first!.events.sharp).toBe(1);
    });

    it.each(["easy", "hard"] as const)("has an %s computer that only guesses as allowed", (level) => {
        let state = start({ players: 1, hard: true });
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
            "Five Keys 2030-01-15 2/6\n\u2b1c\u2b1c\u2b1c\u{1f7e8}\u2b1c\n" + "\u{1f7e9}".repeat(5)
        );
    });
});
