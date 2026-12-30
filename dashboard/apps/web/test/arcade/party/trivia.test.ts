/** The trivia wheel: its built-in questions, and how a match of it is played. */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/app-host", () => ({ host: {} }));
vi.mock("@polaris/db", () => ({ prisma: {} }));

import * as engine from "../../../../arcade/src/lib/party/engine";
import * as store from "../../../../arcade/src/lib/party/match-store";
import type { Action } from "../../../../arcade/src/lib/party/schema";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import * as options from "../../../../arcade/src/lib/party/trivia/options";
import type { HouseRules } from "../../../../arcade/src/lib/party/rules/options";
import { callSeat, resetCallRooms } from "../../../../arcade/src/lib/party/call-matches";
import { BANKS, localeBank, triviaBank } from "../../../../arcade/src/lib/party/trivia/bank";

const HOST = { host: true, playerId: null } as const;
const NOW = 1_000_000;
/** After the wheel has stopped. */
const STOPPED = NOW + options.SPIN_MS;
const start: Action = { type: "start" };

const rules = (changed: Record<string, unknown> = {}): HouseRules =>
    parseRules("trivia", changed)!;

/** A started match; `random` of 0 lands on the first category. */
function match(names: string[], changed: Record<string, unknown> = {}, turns = false) {
    let game = engine.createMatch("trivia", {
        rules: rules(changed),
        bank: triviaBank("en-US", null),
        turns
    });
    for (const [index, name] of names.entries())
        game = engine.joinMatch(game, { id: String(index), name }, NOW)!;
    return engine.act(game, HOST, start, NOW, () => 0)!;
}

const right = (game: engine.Match) => game.quiz!.questions[game.index]!.correct[0]!;
const wrong = (game: engine.Match) => (right(game) + 1) % 4;

const answer = (game: engine.Match, id: string, choice: number, at = STOPPED) =>
    engine.act(game, { host: false, playerId: id }, { type: "answer", choice }, at);

const next = (game: engine.Match, at: number, random = () => 0) =>
    engine.act(game, HOST, { type: "next", phase: "reveal", index: game.index }, at, random)!;

describe("the built-in questions", () => {
    it.each(Object.entries(BANKS))("%s: 60 a category, 20 a level, no repeats", (_, bank) => {
        const all = Object.values(bank).flat();
        expect(Object.keys(bank)).toEqual([...options.CATEGORIES]);
        for (const list of Object.values(bank)) {
            expect(list).toHaveLength(60);
            for (const level of [1, 2, 3])
                expect(list.filter((each) => each.level === level)).toHaveLength(20);
        }
        expect(new Set(all.map((each) => each.id)).size).toBe(all.length);
        expect(new Set(all.map((each) => each.question)).size).toBe(all.length);
        for (const each of all) {
            expect(each.options, each.id).toHaveLength(4);
            expect(new Set(each.options).size, each.id).toBe(4);
            expect(each.question.length, each.id).toBeLessThanOrEqual(200);
            for (const option of each.options)
                expect(option.length, each.id).toBeLessThanOrEqual(80);
        }
    });

    it("holds the same questions in every language", () => {
        const shape = (bank: (typeof BANKS)["en-US"]) =>
            Object.values(bank)
                .flat()
                .map((each) => `${each.id}:${each.level}`);
        expect(shape(BANKS["es-ES"])).toEqual(shape(BANKS["en-US"]));
    });

    it("picks a language, or English", () => {
        expect(localeBank("es-MX")).toBe(BANKS["es-ES"]);
        expect(localeBank("fr-FR")).toBe(BANKS["en-US"]);
        expect(localeBank(undefined)).toBe(BANKS["en-US"]);
    });
});

describe("the wheel", () => {
    it("lands only on enabled categories and asks only the chosen difficulty", () => {
        const off = { geography: false, history: false, science: false, sports: false };
        for (let seed = 0; seed < 40; seed += 1) {
            const random = () => (seed % 40) / 40;
            let game = engine.createMatch("trivia", {
                rules: rules({ ...off, difficulty: "hard" }),
                bank: triviaBank("en-US", null)
            });
            game = engine.joinMatch(game, { id: "0", name: "Ana" }, NOW)!;
            game = engine.act(game, HOST, start, NOW, random)!;
            expect(["entertainment", "general"]).toContain(game.trivia!.category);
            const id = game.trivia!.used[0]!;
            expect(game.trivia!.bank.find((each) => each.id === id)!.level).toBe(3);
        }
    });

    it("never repeats a question while there are others", () => {
        let game = match(["Ana"], { goal: "points", rounds: "40" });
        let at = STOPPED;
        for (let round = 1; round < 40; round += 1) {
            game = next(answer(game, "0", 0, at)!, at + 1_000);
            at += 1_000 + options.SPIN_MS;
        }
        expect(game.trivia!.used).toHaveLength(40);
        expect(new Set(game.trivia!.used).size).toBe(40);
    });

    it("mixes the host's own questions in as a category", () => {
        const bank = triviaBank("en-US", {
            title: "Mine",
            questions: [
                { text: "Q?", options: ["a", "b"], correct: [1], seconds: 20, image: null }
            ]
        });
        expect(bank.filter((each) => each.category === "custom")).toHaveLength(1);
        let game = engine.createMatch("trivia", { rules: rules(), bank });
        game = engine.joinMatch(game, { id: "0", name: "Ana" }, NOW)!;
        game = engine.act(game, HOST, start, NOW, () => 0.999999)!;
        expect(game.trivia!.category).toBe("custom");
        expect(game.quiz!.questions[0]!.text).toBe("Q?");
    });
});

describe("what a screen is sent", () => {
    it("has no answer and no explanation before the reveal", () => {
        const game = match(["Ana", "Ben"]);
        for (const actor of [HOST, { host: false, playerId: "1" }]) {
            const view = engine.viewFor(game, actor, NOW);
            expect(view.question!.correct).toBeNull();
            expect(view.question!.counts).toBeNull();
            expect(view.trivia!.note).toBeNull();
            expect(view.trivia!.spinMs).toBe(options.SPIN_MS);
            // Neither the bank nor the asked question's answer travels
            expect(JSON.stringify(view)).not.toContain('"bank"');
            expect(JSON.stringify(view)).not.toMatch(/"correct":\[/);
        }
        const closed = engine.tick(game, NOW + 60_000)!;
        expect(engine.viewFor(closed, HOST, NOW).question!.correct).toHaveLength(1);
    });

    it("refuses an answer while the wheel is turning", () => {
        const game = match(["Ana"]);
        expect(answer(game, "0", 0, STOPPED - 1)).toBeNull();
        expect(answer(game, "0", 0, STOPPED)).not.toBeNull();
    });
});

describe("scoring and tokens", () => {
    it("adds a bonus for speed, and none where it is off", () => {
        for (const [speedBonus, fast, slow] of [
            [true, 1000, 750],
            [false, 1000, 1000]
        ] as const) {
            let game = match(["Ana", "Ben"], { speedBonus, seconds: "20" });
            game = answer(game, "0", right(game), STOPPED)!;
            game = answer(game, "1", right(game), STOPPED + 10_000)!;
            expect(game.players.map((each) => each.score)).toEqual([fast, slow]);
        }
    });

    it("wins the token of the category answered right", () => {
        let game = match(["Ana", "Ben"]);
        game = answer(game, "0", right(game))!;
        game = answer(game, "1", wrong(game))!;
        expect(game.trivia!.sides.map((side) => side.tokens)).toEqual([["geography"], []]);
    });

    it("ends once a side holds every token", () => {
        const only = { history: false, science: false, sports: false, general: false };
        let game = match(["Ana"], only);
        game = next(answer(game, "0", right(game))!, STOPPED + 1_000, () => 0.9);
        const later = STOPPED + 1_000 + options.SPIN_MS;
        game = next(answer(game, "0", right(game), later)!, later + 1_000);
        expect(game.phase).toBe("over");
        expect(game.trivia!.sides[0]!.tokens).toEqual(["geography", "entertainment"]);
    });

    it("ends after the last round in a points game", () => {
        let game = match(["Ana"], { goal: "points", rounds: "10" });
        let at = STOPPED;
        for (let round = 0; round < 10; round += 1) {
            expect(game.phase).toBe("question");
            game = next(answer(game, "0", right(game), at)!, at + 1_000);
            at += 1_000 + options.SPIN_MS;
        }
        expect(game.phase).toBe("over");
    });

    it("keeps the turn on a right answer going for tokens, and passes it on a wrong one", () => {
        let game = match(["Ana", "Ben"], { play: "takeTurns" });
        expect(answer(game, "1", 0)).toBeNull();
        game = next(answer(game, "0", right(game))!, STOPPED + 1_000);
        expect(game.trivia!.eligible).toEqual(["0"]);
        const later = STOPPED + 1_000 + options.SPIN_MS;
        game = next(answer(game, "0", wrong(game), later)!, later + 1_000);
        expect(game.trivia!.eligible).toEqual(["1"]);
    });
});

describe("teams", () => {
    it("need three players", () => {
        let game = engine.createMatch("trivia", {
            rules: rules({ teams: "2" }),
            bank: triviaBank("en-US", null)
        });
        for (const id of ["0", "1"]) game = engine.joinMatch(game, { id, name: id }, NOW)!;
        expect(engine.act(game, HOST, start, NOW)).toBeNull();
        game = engine.joinMatch(game, { id: "2", name: "2" }, NOW)!;
        expect(engine.act(game, HOST, start, NOW)).not.toBeNull();
    });

    it("may be uneven, and take the first answer of each", () => {
        let game = match(["A", "B", "C"], { teams: "2" });
        expect(game.players.map((each) => each.side)).toEqual(["team-1", "team-2", "team-1"]);
        game = answer(game, "2", right(game))!;
        expect(answer(game, "0", right(game))).toBeNull();
        game = answer(game, "1", wrong(game))!;
        expect(game.phase).toBe("reveal");
        expect(game.trivia!.sides.map((side) => side.right)).toEqual([true, false]);
        expect(game.players[0]!.score).toBe(game.players[2]!.score);
        expect(game.players[0]!.score).toBeGreaterThan(0);
    });

    it("take what most of a team chose", () => {
        let game = match(["A", "B", "C", "D", "E"], { teams: "2", teamAnswer: "majority" });
        const [good, bad] = [right(game), wrong(game)];
        for (const [id, choice] of [
            ["0", bad],
            ["2", good],
            ["4", good],
            ["1", bad],
            ["3", bad]
        ] as const)
            game = answer(game, id, choice)!;
        expect(game.trivia!.sides.map((side) => side.right)).toEqual([true, false]);
    });

    it("seat a late player on the smallest team, and survive one leaving", () => {
        let game = match(["A", "B", "C"], { teams: "2" });
        game = engine.joinMatch(game, { id: "3", name: "D" }, NOW)!;
        expect(game.players[3]!.side).toBe("team-2");
        game = engine.act(game, HOST, { type: "kick", playerId: "0" }, NOW)!;
        expect(game.trivia!.sides).toHaveLength(2);
    });
});

describe("a match on the server", () => {
    beforeEach(() => {
        store.resetMatches();
        resetCallRooms();
    });

    const seen = (code: string, held: string) => {
        const views: engine.MatchView[] = [];
        store.watchMatch(
            code,
            held,
            (event) => event.type === "view" && views.push(event.view),
            () => undefined
        )?.();
        return views[0]!;
    };

    it("plays on one device, passed from player to player", () => {
        vi.useFakeTimers();
        const opened = store.openMatch({
            kind: "trivia",
            ownerId: "u1",
            quiz: null,
            guests: false,
            playAs: null,
            names: ["Ana", "Ben"],
            locale: "es-ES"
        })!;
        for (const name of ["Ana", "Ben"]) {
            expect(seen(opened.code, opened.token).trivia!.answerer).toBe(name);
            expect(seen(opened.code, opened.token).question!.text).toBe("");
            expect(store.actInMatch(opened.code, opened.token, { type: "ready" })).toBe("ok");
            vi.advanceTimersByTime(options.SPIN_MS);
            expect(
                store.actInMatch(opened.code, opened.token, { type: "answer", choice: 0 })
            ).toBe("ok");
        }
        expect(seen(opened.code, opened.token).phase).toBe("reveal");
        vi.useRealTimers();
    });

    it("is played in a call without a quiz being written", () => {
        const seat = callSeat("call:1", "trivia", { id: "u1", name: "Ana", locale: "es-ES" });
        expect("refused" in seat).toBe(false);
        if ("refused" in seat) return;
        expect(store.actInMatch(seat.code, seat.token, start)).toBe("ok");
        expect(seen(seat.code, seat.token).question!.options).toHaveLength(4);
    });
});
