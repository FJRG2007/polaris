import { afterEach, describe, expect, it, vi } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as store from "../../../../arcade/src/lib/party/match-store";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { computerAction } from "../../../../arcade/src/lib/party/computer";
import { RACES } from "../../../../arcade/src/lib/party/race/rules";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { RACE_KINDS, type RaceKind } from "../../../../arcade/src/lib/party/race/types";

/** A repeatable stream of numbers. */
function seeded(seed: number) {
    let state = seed;
    return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

function seated(kind: RaceKind, house: Record<string, string | boolean>) {
    const rules = parseRules(kind, house)!;
    let match = engine.createMatch(kind, { rules });
    for (let seat = 0; seat < Number(rules.players); seat++)
        match = engine.joinMatch(match, { id: String(seat), name: `P${seat}`, computer: true })!;
    return match;
}

/** Bots on every seat until somebody wins, every move of theirs a legal one. */
function playOut(kind: RaceKind, house: Record<string, string | boolean>, seed: number) {
    const random = seeded(seed);
    let match = seated(kind, house);
    for (let step = 0; match.phase === "playing" && step < 20_000; step++) {
        const race = match.race!;
        const seat = race.turn;
        const action = computerAction(match, seat, seed % 2 ? "hard" : "easy")!;
        if (action.type === "move")
            expect(RACES[kind].moves(race, match.rules)).toContain(action.move);
        const next = engine.act(match, { host: false, playerId: String(seat) }, action, 0, random);
        expect(next).not.toBeNull();
        match = next!;
        for (const own of match.race!.pawns)
            for (const at of own) expect(at).toBeGreaterThanOrEqual(-1);
    }
    return match;
}

describe("bots play whole games", () => {
    const variants: Record<RaceKind, Record<string, string | boolean>[]> = {
        parchis: [
            { players: "2" },
            { players: "3", dice: "two" },
            { players: "4", leave: "fiveOrSix", barriers: false, captureBonus: false },
            { players: "4", dice: "two", threeSixes: false, homeBonus: false }
        ],
        goose: [
            { players: "2" },
            { players: "4", dice: "two", bounce: false },
            { players: "3", death: false }
        ]
    };
    for (const kind of RACE_KINDS)
        it(`finishes every ${kind} game`, () => {
            for (const [index, house] of variants[kind].entries())
                for (let seed = 1; seed <= 6; seed++) {
                    const match = playOut(kind, house, seed * 31 + index);
                    expect(match.phase).toBe("over");
                    expect(match.players[match.race!.winner!]!.score).toBe(1);
                }
        });
});

describe("a race match", () => {
    it("starts once every seat is filled", () => {
        let match = engine.createMatch("parchis");
        expect(engine.maxPlayers(match)).toBe(4);
        for (let seat = 0; seat < 4; seat++) {
            expect(match.phase).toBe("lobby");
            match = engine.joinMatch(match, { id: String(seat), name: `P${seat}` })!;
        }
        expect(match.phase).toBe("playing");
        expect(engine.viewFor(match, { host: false, playerId: "3" }, 0).race).not.toBeNull();
    });

    it("is started by its host with two players, on the board for two", () => {
        for (const kind of RACE_KINDS) {
            let match = engine.createMatch(kind, { rules: parseRules(kind, { players: "4" })! });
            for (let seat = 0; seat < 2; seat++)
                match = engine.joinMatch(match, { id: String(seat), name: `P${seat}` })!;
            expect(match.phase).toBe("lobby");
            const start = { type: "start" } as const;
            expect(engine.act(match, { host: false, playerId: "1" }, start, 0)).toBeNull();
            const started = engine.act(match, { host: true, playerId: "0" }, start, 0)!;
            expect(started.phase).toBe("playing");
            expect(started.race!.pawns).toHaveLength(2);
            expect(engine.maxPlayers(started)).toBe(2);
        }
    });

    it("lets any table start with the players there, never one its rules have no count for", () => {
        const seat = (kind: "shed" | "chinchon" | "dominoes" | "brisca", count: number) => {
            let match = engine.createMatch(kind, { rules: parseRules(kind, { players: kind === "shed" || kind === "chinchon" ? 4 : "4" })! });
            for (let index = 0; index < count; index++)
                match = engine.joinMatch(match, { id: String(index), name: `P${index}` })!;
            return engine.act(match, { host: true, playerId: "0" }, { type: "start" }, 0);
        };
        for (const kind of ["shed", "chinchon", "dominoes", "brisca"] as const) {
            const started = seat(kind, 2)!;
            expect(started.phase).toBe("playing");
            expect(engine.maxPlayers(started)).toBe(2);
        }
        // Brisca is played by two or by four, never by three
        expect(seat("brisca", 3)).toBeNull();
    });

    it("gives a person who arrives a computer's seat, even once the game is on", () => {
        let match = engine.createMatch("parchis", { rules: parseRules("parchis", { players: "2" })! });
        match = engine.joinMatch(match, { id: "0", name: "Ana" })!;
        match = engine.joinMatch(match, { id: "bot", name: "Computer", computer: true })!;
        expect(match.phase).toBe("playing");
        const joined = engine.joinMatch(match, { id: "1", name: "Ben" })!;
        expect(joined.players[1]).toMatchObject({ id: "1", name: "Ben", computer: false });
        expect(joined.phase).toBe("playing");
        expect(engine.joinMatch(joined, { id: "2", name: "Cy" })).toBeNull();
    });

    it("is not started by its host alone", () => {
        let match = engine.createMatch("parchis");
        match = engine.joinMatch(match, { id: "0", name: "P0" })!;
        expect(engine.act(match, { host: true, playerId: "0" }, { type: "start" }, 0)).toBeNull();
    });

    it("throws and moves only for the seat to play", () => {
        const match = seated("goose", {});
        const roll = { type: "roll" } as const;
        expect(engine.act(match, { host: false, playerId: "1" }, roll, 0)).toBeNull();
        expect(engine.act(match, { host: true, playerId: null }, roll, 0)).toBeNull();
        const move = { type: "move", move: 0 } as const;
        expect(engine.act(match, { host: false, playerId: "0" }, move, 0)).toBeNull();
        expect(engine.act(match, { host: false, playerId: "0" }, roll, 0)!.race!.rolls).toBe(1);
    });

    it("takes no clock and no dice sent by a player", () => {
        const match = engine.createMatch("parchis");
        const clock = { type: "clock", minutes: 3 } as const;
        expect(engine.act(match, { host: true, playerId: null }, clock, 0)).toBeNull();
        expect(actionSchema.safeParse({ type: "roll", dice: [6] }).success).toBe(false);
    });

    it("is played again, and goes back to waiting when a seat empties", () => {
        const over = playOut("goose", {}, 5);
        const again = engine.act(over, { host: false, playerId: "1" }, { type: "rematch" }, 0)!;
        expect(again.phase).toBe("playing");
        expect(again.race!.turn).toBe(1);
        const left = engine.act(again, { host: false, playerId: "1" }, { type: "leave" }, 0)!;
        expect(left.phase).toBe("lobby");
        expect(left.race).toBeNull();
    });
});

describe("a hosted race", () => {
    afterEach(() => {
        store.resetMatches();
        vi.useRealTimers();
    });

    it("fills every empty seat with computers, which then play", () => {
        vi.useFakeTimers();
        const opened = store.openMatch({
            kind: "parchis",
            ownerId: "owner",
            quiz: null,
            guests: false,
            playAs: null,
            rules: parseRules("parchis", { players: "3" })!
        })!;
        const add = (name: string) =>
            store.actInMatch(opened.code, opened.token, {
                type: "computer",
                level: "easy",
                name
            });
        expect(add("A")).toBe("ok");
        expect(add("B")).toBe("ok");
        expect(add("C")).toBe("ok");
        expect(add("D")).toBe("refused");
        const seen: number[] = [];
        store.watchMatch(
            opened.code,
            opened.token,
            (event) => event.type === "view" && seen.push(event.view.race!.rolls),
            () => undefined
        );
        vi.advanceTimersByTime(30_000);
        expect(seen.at(-1)).toBeGreaterThan(3);
    });
});
