import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { follow } from "../../../../arcade/src/lib/progress/round";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import * as game from "../../../../arcade/src/lib/party/telephone/game";
import { MAX_SKETCH_POINTS } from "../../../../arcade/src/lib/party/telephone/limits";

const NOW = 1_000_000;
const HOST = { host: true, playerId: null } as const;
const as = (id: string) => ({ host: false, playerId: id });

function table(count: number): engine.Match {
    let match = engine.createMatch("telephone");
    for (let seat = 0; seat < count; seat += 1)
        match = engine.joinMatch(match, { id: `p${seat}`, name: `P${seat}` }, NOW) ?? match;
    return match;
}

const started = (count: number) => engine.act(table(count), HOST, { type: "start" }, NOW)!;
const state = (match: engine.Match) => match.extra as game.TelephoneState;

/** Everybody hands in what the step asks for. */
function step(match: engine.Match): engine.Match {
    const at = state(match).step;
    for (const id of state(match).order) {
        const action =
            game.taskOf(at) === "draw"
                ? { type: "sketch" as const, step: at, ops: [], done: true }
                : { type: "tell" as const, step: at, text: `${id} at ${at}`, done: true };
        match = engine.act(match, as(id), action, NOW)!;
    }
    return match;
}

function toReveal(count: number): engine.Match {
    let match = started(count);
    for (let at = 0; at < count; at += 1) match = step(match);
    return match;
}

describe("Scribble Chain", () => {
    it("needs three to start and seats sixteen", () => {
        expect(engine.act(table(2), HOST, { type: "start" }, NOW)).toBeNull();
        expect(table(20).players).toHaveLength(16);
    });

    it("never hands anybody their own book again, for every table size", () => {
        for (let count = 3; count <= 16; count += 1) {
            for (let seat = 0; seat < count; seat += 1) {
                const held = Array.from({ length: count }, (_, at) => game.bookAt(seat, at, count));
                expect(held[0]).toBe(seat);
                expect(held.slice(1)).not.toContain(seat);
                expect(new Set(held).size).toBe(count);
            }
        }
    });

    it("alternates drawing and describing, each book passing every player", () => {
        const match = toReveal(5);
        for (const [book, pages] of state(match).books.entries()) {
            expect(pages.map((page) => page.type)).toEqual([
                "text",
                "drawing",
                "text",
                "drawing",
                "text"
            ]);
            expect(pages[0]!.by).toBe(`p${book}`);
            expect(new Set(pages.map((page) => page.by)).size).toBe(5);
        }
        expect(state(match).stage).toBe("reveal");
        expect(match.deadline).toBeNull();
    });

    it("refuses the wrong kind, an old step and a second hand-in", () => {
        let match = started(3);
        const sketch = { type: "sketch", step: 0, ops: [], done: true } as const;
        expect(engine.act(match, as("p0"), sketch, NOW)).toBeNull();
        const tell = { type: "tell", step: 0, text: "a cat", done: true } as const;
        expect(engine.act(match, as("p0"), { ...tell, step: 1 }, NOW)).toBeNull();
        expect(engine.act(match, as("p0"), { ...tell, text: "" }, NOW)).toBeNull();
        match = engine.act(match, as("p0"), tell, NOW)!;
        expect(engine.act(match, as("p0"), tell, NOW)).toBeNull();
        expect(engine.viewFor(match, as("p0"), NOW).extra).toMatchObject({ submitted: true });
    });

    it("hands in what was saved when the time runs out, and fills what is blank", () => {
        let match = started(3);
        const draft = { type: "tell", step: 0, text: "half a sentence", done: false } as const;
        match = engine.act(match, as("p0"), draft, NOW)!;
        expect(engine.tick(match, match.deadline! - 1)).toBeNull();
        match = engine.tick(match, match.deadline!, () => 0.5)!;
        expect(state(match).step).toBe(1);
        expect(state(match).books[0]![0]).toMatchObject({ text: "half a sentence" });
        expect(state(match).books[1]![0]).toMatchObject({ text: "", idea: 10 });
        match = engine.tick(match, match.deadline!)!;
        expect(state(match).books[0]![1]).toEqual({ type: "drawing", by: "p1", ops: [] });
    });

    it("shows each player only the page they answer", () => {
        const match = step(started(3));
        const view = engine.viewFor(match, as("p1"), NOW).extra as game.TelephoneView;
        expect(view.task).toBe("draw");
        expect(view.source).toMatchObject({ text: "p0 at 0" });
        expect(view.book).toBeNull();
        expect(JSON.stringify(view)).not.toContain("p2 at 0");
        const screen = engine.viewFor(match, HOST, NOW).extra as game.TelephoneView;
        expect(screen.task).toBeNull();
        expect(screen.waiting).toEqual(["P0", "P1", "P2"]);
    });

    it("reveals a page at a time, in book order, and once a press", () => {
        let match = toReveal(3);
        const seen: string[] = [];
        for (let turn = 0; state(match).stage === "reveal"; turn += 1) {
            const view = engine.viewFor(match, HOST, NOW).extra as game.TelephoneView;
            seen.push(`${view.book!.index}:${view.book!.pages.length}`);
            const advance = { type: "advance", at: turn } as const;
            expect(engine.act(match, as("p1"), advance, NOW)).toBeNull();
            match = engine.act(match, HOST, advance, NOW)!;
            expect(engine.act(match, HOST, advance, NOW)).toBeNull();
        }
        expect(seen).toEqual(["0:1", "0:2", "0:3", "1:1", "1:2", "1:3", "2:1", "2:2", "2:3"]);
        expect(state(match).stage).toBe("vote");
    });

    it("counts likes, and takes a favorite vote for another's book", () => {
        let match = toReveal(3);
        match = engine.act(match, HOST, { type: "advance", at: 0 }, NOW)!;
        const like = { type: "like", book: 0, page: 1 } as const;
        expect(engine.act(match, as("p1"), like, NOW)).toBeNull();
        expect(engine.act(match, as("p0"), { ...like, page: 2 }, NOW)).toBeNull();
        match = engine.act(match, as("p0"), like, NOW)!;
        expect(state(match).likes["0:1"]).toEqual(["p0"]);
        while (state(match).stage === "reveal")
            match = engine.act(match, HOST, { type: "advance", at: state(match).seq }, NOW)!;
        expect(engine.act(match, as("p0"), { type: "favorite", book: 0 }, NOW)).toBeNull();
        match = engine.act(match, as("p0"), { type: "favorite", book: 2 }, NOW)!;
        match = engine.act(match, as("p1"), { type: "favorite", book: 2 }, NOW)!;
        match = engine.act(match, as("p2"), { type: "favorite", book: 0 }, NOW)!;
        expect(match.phase).toBe("over");
        expect(state(match).winnerIds).toEqual(["p2"]);
        expect(state(match).scores).toEqual({ p0: 3, p1: 1, p2: 6 });
        match = engine.act(match, as("p1"), { type: "open", book: 1 }, NOW)!;
        const mine = engine.viewFor(match, as("p1"), NOW).extra as game.TelephoneView;
        expect(mine.book!.index).toBe(1);
    });

    it("shares a tied vote, closes it on time and records who won", () => {
        let match = toReveal(3);
        while (state(match).stage === "reveal")
            match = engine.act(match, HOST, { type: "advance", at: state(match).seq }, NOW)!;
        const round = follow(null, table(3), started(3), seats, NOW).round!;
        match = engine.act(match, as("p0"), { type: "favorite", book: 1 }, NOW)!;
        match = engine.act(match, as("p1"), { type: "favorite", book: 0 }, NOW)!;
        const over = engine.tick(match, match.deadline!)!;
        expect(state(over).winnerIds).toEqual(["p0", "p1"]);
        const { results } = follow(round, match, over, seats, NOW);
        expect(results.map((result) => result.outcome)).toEqual(["win", "win", "loss"]);
    });

    it("goes on without somebody who left, while three remain", () => {
        let match = started(4);
        for (const id of ["p0", "p1", "p2"]) {
            const tell = { type: "tell", step: 0, text: id, done: true } as const;
            match = engine.act(match, as(id), tell, NOW)!;
        }
        match = engine.act(match, as("p3"), { type: "leave" }, NOW)!;
        expect(state(match).step).toBe(1);
        match = engine.act(match, HOST, { type: "kick", playerId: "p2" }, NOW)!;
        expect(match.phase).toBe("lobby");
        expect(match.extra).toBeNull();
    });

    it("bounds and cleans what is sent", () => {
        const tell = { type: "tell", step: 0, done: true };
        const clean = actionSchema.parse({ ...tell, text: "  a\u202e  cat \u0000 " });
        expect(clean).toMatchObject({ text: "a cat" });
        expect(actionSchema.safeParse({ ...tell, text: "x".repeat(101) }).success).toBe(false);
        const points = new Array((MAX_SKETCH_POINTS / 4) * 2).fill(5);
        const stroke = { do: "line", id: 1, color: 1, size: 1, points };
        const sketch = { type: "sketch", step: 1, done: true };
        expect(actionSchema.safeParse({ ...sketch, ops: [stroke] }).success).toBe(true);
        const heavy = { ...sketch, ops: new Array(5).fill(stroke) };
        expect(actionSchema.safeParse(heavy).success).toBe(false);
    });
});

const seats = {
    accounts: new Map([
        ["p0", "u0"],
        ["p1", "u1"],
        ["p2", "u2"]
    ]),
    computers: new Map()
};
