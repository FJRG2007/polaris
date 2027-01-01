import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    user: null as null | { id: string; name: string },
    rows: new Map<string, string>()
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        apiSession: {
            apiUser: async () => state.user ?? new Response(null, { status: 401 })
        },
        session: {
            requireUser: async () => state.user,
            requirePermission: async () => state.user,
            sessionCan: async () => true
        },
        requestContext: { clientIp: async () => "192.0.2.1" },
        rateLimitService: { rateLimit: async () => ({ ok: true, retryAfterMs: 0 }) }
    }
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        setting: {
            findUnique: async ({ where }: { where: { key: string } }) => {
                const value = state.rows.get(where.key);
                return value === undefined ? null : { value };
            },
            upsert: async ({
                where,
                create
            }: {
                where: { key: string };
                create: { value: string };
            }) => void state.rows.set(where.key, create.value)
        }
    }
}));

import { gridMove } from "../../../../arcade/src/lib/party/ai";
import * as sea from "../../../../arcade/src/lib/party/rules/sea";
import * as engine from "../../../../arcade/src/lib/party/engine";
import * as grid from "../../../../arcade/src/lib/party/rules/grid";
import * as dots from "../../../../arcade/src/lib/party/boards/dots";
import * as house from "../../../../arcade/src/lib/party/house-rules";
import * as store from "../../../../arcade/src/lib/party/match-store";
import { quizPoints } from "../../../../arcade/src/lib/party/rules/quiz";
import * as checkers from "../../../../arcade/src/lib/party/boards/checkers";
import { boardMove } from "../../../../arcade/src/lib/party/boards/computer";
import type { Position } from "../../../../arcade/src/lib/party/boards/types";
import { RULES, playMove } from "../../../../arcade/src/lib/party/boards/rules";
import { GET, PUT } from "../../../../arcade/src/routes/api/arcade/rules/route";
import type { HouseRules } from "../../../../arcade/src/lib/party/rules/options";
import { POST as open } from "../../../../arcade/src/routes/api/arcade/party/route";
import type { BoardKind } from "../../../../arcade/src/lib/party/boards/types";
import { PARTY_KINDS, type Action, type PartyKind } from "../../../../arcade/src/lib/party/schema";

const rulesFor = (kind: PartyKind, input: Record<string, unknown>) =>
    house.parseRules(kind, input)!;

function send(url: string, method: string, body: unknown) {
    return new Request(`http://localhost${url}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
}

function seated(kind: PartyKind, input: Record<string, unknown> = {}) {
    let match = engine.createMatch(kind, { rules: rulesFor(kind, input) });
    match = engine.joinMatch(match, { id: "a", name: "Ana" })!;
    return engine.joinMatch(match, { id: "b", name: "Ben" })!;
}

const act = (match: engine.Match, id: string, action: Action) =>
    engine.act(match, { host: false, playerId: id }, action, Date.now());

/** An empty checkers board with these pieces on it, seat 0 to move. */
function draughts(pieces: Record<number, number>, rules: HouseRules = {}): Position {
    const cells = new Array<number>(64).fill(-1);
    for (const [cell, piece] of Object.entries(pieces)) cells[Number(cell)] = piece;
    return { ...RULES.checkers.start(0, rules), cells };
}

beforeEach(() => {
    state.user = { id: "u1", name: "Ana" };
    state.rows.clear();
    store.resetMatches();
});

describe("the schema", () => {
    it("completes every game with its standard rules", () => {
        for (const kind of PARTY_KINDS) {
            const rules = house.defaultRules(kind);
            expect(Object.keys(rules)).toEqual(Object.keys(house.gameOptions(kind)));
            expect(house.changedRules(kind, rules)).toEqual([]);
        }
    });

    it("refuses what a game does not offer", () => {
        expect(house.parseRules("sea", { hitAgain: "yes" })).toBeNull();
        expect(house.parseRules("sea", { size: "8" })).toBeNull();
        expect(house.parseRules("dots", { maxExtra: 6 })).toBeNull();
        expect(house.parseRules("dots", { maxExtra: 1.5 })).toBeNull();
        expect(house.parseRules("dots", { size: "100" })).toBeNull();
        expect(house.parseRules("gomoku", [])).toBeNull();
    });

    it("keeps only the still valid part of a saved set", () => {
        const rules = house.sanitizeRules("mancala", { stones: 6, leftovers: "gone", other: 1 });
        expect(rules).toEqual({ stones: 6, emptyCapture: false, leftovers: "owner" });
    });

    it("is checked by the server when a match opens", async () => {
        const body = { kind: "dots", play: true, guests: false };
        for (const rules of [{ size: "99" }, { extra: true }, "none"]) {
            const refused = await open(send("/api/arcade/party", "POST", { ...body, rules }));
            expect(refused.status).toBe(400);
        }
        const response = await open(
            send("/api/arcade/party", "POST", { ...body, rules: { size: "3" } })
        );
        const { code, token } = (await response.json()) as { code: string; token: string };
        const seen: engine.MatchView[] = [];
        store.watchMatch(
            code,
            token,
            (event) => event.type === "view" && seen.push(event.view),
            () => undefined
        )!();
        expect(seen[0]!.rules).toMatchObject({ size: "3", extraTurn: true });
    });
});

describe("saved defaults", () => {
    const get = async (kind: string) =>
        (await GET(new Request(`http://localhost/api/arcade/rules?kind=${kind}`))).json();

    it("prefill the next match of that game, per account", async () => {
        const saved = await PUT(
            send("/api/arcade/rules", "PUT", { kind: "sea", rules: { hitAgain: true } })
        );
        expect(saved.status).toBe(200);
        expect((await get("sea")).rules).toMatchObject({ hitAgain: true, weapons: true });
        expect((await get("dots")).rules).toEqual(house.defaultRules("dots"));
        state.user = { id: "u2", name: "Ben" };
        expect((await get("sea")).rules).toEqual(house.defaultRules("sea"));
    });

    it("refuses a bad save and a stranger", async () => {
        const bad = await PUT(
            send("/api/arcade/rules", "PUT", { kind: "sea", rules: { fleet: "huge" } })
        );
        expect(bad.status).toBe(400);
        expect(state.rows.size).toBe(0);
        state.user = null;
        const stranger = await GET(new Request("http://localhost/api/arcade/rules?kind=sea"));
        expect(stranger.status).toBe(401);
    });
});

describe("sea battle", () => {
    const fleet = sea.FLEET.map((length, row) => ({
        cell: row * 2 * sea.SEA_SIZE,
        length,
        horizontal: true
    }));
    function atSea(input: Record<string, unknown>) {
        let match = seated("sea", input);
        match = act(match, "a", { type: "place", ships: fleet })!;
        return act(match, "b", { type: "place", ships: fleet })!;
    }

    it("lets a hit shoot again, as standard, unless the rule is off", () => {
        const again = act(atSea({}), "a", { type: "shoot", cell: 0 })!;
        expect(again.turn).toBe(0);
        expect(act(again, "a", { type: "shoot", cell: 99 })!.turn).toBe(1);
        expect(act(atSea({ hitAgain: false }), "a", { type: "shoot", cell: 0 })!.turn).toBe(1);
    });

    it("plays without the special weapons", () => {
        const match = atSea({ weapons: false });
        expect(match.arsenals[0]).toEqual(sea.NO_ARSENAL);
        expect(act(match, "a", { type: "shoot", cell: 0, weapon: "torpedo" })).toBeNull();
    });

    it("takes exactly the fleet and spacing its rules ask for", () => {
        const paper = rulesFor("sea", { fleet: "paper" });
        const ships = sea.randomFleet(Math.random, paper);
        expect(sea.validFleet(ships, paper)).toBe(true);
        expect(sea.validFleet(ships)).toBe(false);
        expect(
            act(seated("sea", { fleet: "paper" }), "a", { type: "place", ships })
        ).not.toBeNull();
        expect(act(seated("sea"), "a", { type: "place", ships })).toBeNull();
        const side = fleet.map((ship, row) => ({ ...ship, cell: row * sea.SEA_SIZE }));
        expect(sea.validFleet(side)).toBe(false);
        expect(sea.validFleet(side, rulesFor("sea", { touching: true }))).toBe(true);
    });
});

describe("dots and boxes", () => {
    /** Draws the three other sides of the first boxes, then closes them in turn. */
    function closing(input: Record<string, unknown>, boxes: number): Position {
        const position = RULES.dots.start(0, rulesFor("dots", input));
        const cells = [...position.cells];
        for (let box = 0; box < boxes; box++) {
            const [, ...others] = dots.boxLines(5)[box * 2]!;
            for (const line of others) cells[line] = 1;
        }
        return { ...position, cells };
    }
    const close = (position: Position, box: number) =>
        playMove("dots", position, dots.boxLines(5)[box * 2]![0]!)!;

    it("gives the extra turn only where the rule is on", () => {
        expect(close(closing({}, 1), 0).turn).toBe(0);
        expect(close(closing({ extraTurn: false }, 1), 0).turn).toBe(1);
    });

    it("stops at the most extra turns in a row", () => {
        const first = close(closing({ maxExtra: 1 }, 2), 0);
        expect(first.turn).toBe(0);
        expect(close(first, 1).turn).toBe(1);
        expect(close(close(closing({}, 2), 0), 1).turn).toBe(0);
    });

    it("plays on the chosen size, with the border drawn or not", () => {
        const small = RULES.dots.start(0, rulesFor("dots", { size: "3", border: true }));
        expect(small.cells).toHaveLength(dots.lineCount(3));
        expect(small.boxes).toHaveLength(9);
        expect(small.cells.filter((each) => each === dots.BORDER)).toHaveLength(12);
        expect(RULES.dots.moves(small)).toHaveLength(12);
        expect(RULES.dots.moves(RULES.dots.start(0))).toHaveLength(60);
    });
});

describe("grid games", () => {
    it("loses with a line in misere three in a row", () => {
        let match = seated("three", { misere: true });
        for (const [id, move] of [
            ["a", 0],
            ["b", 3],
            ["a", 1],
            ["b", 4],
            ["a", 2]
        ] as const)
            match = act(match, id, { type: "move", move })!;
        expect(match.winner).toBe(1);
    });

    it("asks for four on a wider board", () => {
        expect(grid.gridShape(false, { board: "5" })).toMatchObject({ width: 5, need: 4 });
        expect(seated("three", { board: "4" }).board).toHaveLength(16);
        expect(seated("four", { board: "9x7" }).board).toHaveLength(63);
    });

    it("pops your own bottom disc only where the rule is on", () => {
        const drop = (match: engine.Match, id: string, move: number) =>
            act(match, id, { type: "move", move })!;
        const start = drop(drop(seated("four", { popOut: true }), "a", 0), "b", 0);
        const popped = drop(start, "a", 7);
        expect(popped.board[35]).toBe(1);
        expect(popped.board.filter((each) => each !== null)).toHaveLength(1);
        // Somebody else's disc stays where it is
        expect(act(popped, "b", { type: "move", move: 8 })).toBeNull();
        const plain = drop(drop(seated("four"), "a", 0), "b", 0);
        expect(act(plain, "a", { type: "move", move: 7 })).toBeNull();
    });

    it("has a computer that plays by the same rules", () => {
        const misere = grid.gridShape(false, { misere: true });
        const board: grid.Cell[] = [0, 0, null, 1, 1, null, null, null, null];
        for (const level of ["easy", "hard"] as const)
            expect(gridMove(board, misere, 0, level)).not.toBe(2);
    });
});

describe("gomoku", () => {
    function winner(line: string, stones: number[], rivals: number[] = []) {
        const position = RULES.gomoku.start(0, rulesFor("gomoku", { line }));
        const cells = [...position.cells];
        for (const cell of stones) cells[cell] = 0;
        for (const cell of rivals) cells[cell] = 1;
        return playMove("gomoku", { ...position, cells }, 3)!.winner;
    }

    it("counts six or a shut five as the rule says", () => {
        expect(winner("free", [0, 1, 2, 4, 5])).toBe(0);
        expect(winner("exact", [0, 1, 2, 4, 5])).toBeNull();
        expect(winner("exact", [1, 2, 4, 5])).toBe(0);
        expect(winner("caro", [1, 2, 4, 5], [0, 6])).toBeNull();
        expect(winner("caro", [1, 2, 4, 5], [0])).toBe(0);
        expect(winner("free", [1, 2, 4, 5], [0, 6])).toBe(0);
    });

    it("plays on a 19 board", () => {
        const match = seated("gomoku", { size: "19" });
        expect(match.position!.cells).toHaveLength(361);
        expect(act(match, "a", { type: "move", move: 360 })).not.toBeNull();
        expect(act(seated("gomoku"), "a", { type: "move", move: 360 })).toBeNull();
    });
});

describe("checkers", () => {
    it("lets a king fly only where the rule is on", () => {
        const far = 56 * 64 + 7;
        expect(RULES.checkers.moves(draughts({ 56: 2, 1: 1 }))).not.toContain(far);
        expect(RULES.checkers.moves(draughts({ 56: 2, 1: 1 }, { flyingKings: true }))).toContain(
            far
        );
        const taken = playMove("checkers", draughts({ 56: 2, 35: 1 }, { flyingKings: true }), far)!;
        expect(taken.removed).toEqual([35]);
    });

    it("captures backward and may decline where the rules say", () => {
        const back = 26 * 64 + 44;
        expect(RULES.checkers.moves(draughts({ 26: 0, 35: 1 }))).not.toContain(back);
        expect(RULES.checkers.moves(draughts({ 26: 0, 35: 1 }, { backwardCapture: true }))).toEqual(
            [back]
        );
        const pieces = { 44: 0, 35: 1 };
        expect(RULES.checkers.moves(draughts(pieces)).every((move) => move === 44 * 64 + 26)).toBe(
            true
        );
        const free = RULES.checkers.moves(draughts(pieces, { forcedCapture: false }));
        expect(free.some((move) => !checkers.isJump(draughts(pieces).cells, move))).toBe(true);
    });

    it("turns the win round when giving away", () => {
        const move = 44 * 64 + 26;
        expect(playMove("checkers", draughts({ 44: 0, 35: 1 }), move)!.winner).toBe(0);
        const giveaway = draughts({ 44: 0, 35: 1 }, { giveaway: true });
        expect(playMove("checkers", giveaway, move)!.winner).toBe(1);
    });
});

describe("reversi", () => {
    it("lets the players place the first four discs", () => {
        let position = RULES.reversi.start(0, rulesFor("reversi", { opening: "classic" }));
        expect(position.cells.every((each) => each === -1)).toBe(true);
        for (const cell of [27, 28, 36, 35]) position = playMove("reversi", position, cell)!;
        expect(position.winner).toBeNull();
        expect(RULES.reversi.moves(position).length).toBeGreaterThan(0);
    });

    it("gives the game to the fewest where asked", () => {
        for (const [fewest, winner] of [
            [false, 0],
            [true, 1]
        ] as const) {
            const start = RULES.reversi.start(0, rulesFor("reversi", { fewest }));
            const cells = new Array<number>(64).fill(-1);
            cells[0] = 0;
            cells[1] = 1;
            expect(playMove("reversi", { ...start, cells }, 2)!.winner).toBe(winner);
        }
    });
});

describe("mancala", () => {
    const at = (input: Record<string, unknown>, cells: number[]) =>
        playMove(
            "mancala",
            { ...RULES.mancala.start(0, rulesFor("mancala", input)), cells },
            cells.findIndex((each) => each > 0)
        )!;

    it("starts with the chosen stones", () => {
        const position = RULES.mancala.start(0, rulesFor("mancala", { stones: 6 }));
        expect(position.cells[0]).toBe(6);
        expect(position.cells[6]).toBe(0);
    });

    it("captures across an empty pit only where the rule is on", () => {
        const cells = [1, 0, 0, 0, 0, 1, 0, 3, 0, 0, 0, 0, 0, 0];
        expect(at({}, [...cells]).cells[6]).toBe(0);
        expect(at({ emptyCapture: true }, [...cells]).cells[6]).toBe(1);
    });

    it("gives the leftovers to the side the rule names", () => {
        const cells = [0, 0, 0, 0, 0, 1, 0, 3, 0, 0, 0, 0, 0, 0];
        expect(at({}, [...cells]).cells[13]).toBe(3);
        const finisher = at({ leftovers: "finisher" }, [...cells]);
        expect([finisher.cells[6], finisher.cells[13]]).toEqual([4, 0]);
    });
});

describe("quiz and computer", () => {
    it("scores without speed where the bonus is off", () => {
        expect(quizPoints(true, 9_000, 10_000)).toBe(550);
        expect(quizPoints(true, 9_000, 10_000, false)).toBe(1000);
    });

    it("finds a legal move under every variant", () => {
        const variants: [BoardKind, HouseRules][] = [
            ["gomoku", { size: "19", line: "caro" }],
            ["reversi", { opening: "classic", fewest: true }],
            ["checkers", { flyingKings: true, giveaway: true, forcedCapture: false }],
            ["dots", { size: "8", border: true }],
            ["mancala", { stones: 6, emptyCapture: true }]
        ];
        for (const [kind, input] of variants) {
            let position = RULES[kind].start(0, rulesFor(kind, input));
            for (let turn = 0; turn < 12 && position.winner === null; turn++) {
                const move = boardMove(kind, position, "hard");
                expect(RULES[kind].moves(position)).toContain(move);
                position = playMove(kind, position, move)!;
            }
        }
    });
});
