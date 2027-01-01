/** The drawing game's rules: turns, word choice, guessing, hints and the canvas. */

import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { en } from "../../../../arcade/src/lib/party/draw/words/en";
import { es } from "../../../../arcade/src/lib/party/draw/words/es";
import { maskWord } from "../../../../arcade/src/lib/party/draw/game";
import { actionSchema } from "../../../../arcade/src/lib/party/schema";
import { judgeGuess } from "../../../../arcade/src/lib/party/draw/guess";
import { parseRules } from "../../../../arcade/src/lib/party/house-rules";
import { BUILT_IN_WORDS, wordText } from "../../../../arcade/src/lib/party/draw/words";
import { applyInk, MAX_OPS, type InkOp } from "../../../../arcade/src/lib/party/draw/ink";

const HOST = { host: true, playerId: "a" } as const;
const as = (playerId: string) => ({ host: false, playerId });
const first = () => 0;

function opened(names = ["a", "b", "c"], more: Record<string, unknown> = {}) {
    let match = engine.createMatch("draw", { rules: parseRules("draw", more)! });
    for (const id of names) match = engine.joinMatch(match, { id, name: id }, 0)!;
    return match;
}

const started = (names?: string[], more?: Record<string, unknown>) =>
    engine.act(opened(names, more), HOST, { type: "start" }, 0, first)!;

/** Player `a` has picked the first word, at time 0. */
const drawing = (names?: string[], more?: Record<string, unknown>) =>
    engine.act(started(names, more), as("a"), { type: "pick", choice: 0 }, 0, first)!;

const word = (match: engine.Match) => wordText(match.draw!.word!, "en");

describe("turns", () => {
    it("waits for the host and needs somebody to guess", () => {
        expect(opened().phase).toBe("lobby");
        expect(engine.act(opened(["a"]), HOST, { type: "start" }, 0)).toBeNull();
        expect(engine.act(opened(), as("b"), { type: "start" }, 0)).toBeNull();
    });

    it("offers the drawer alone as many words as the rules say", () => {
        const match = started(undefined, { choices: "4" });
        expect(engine.viewFor(match, HOST, 0).draw!.choices).toHaveLength(4);
        expect(engine.viewFor(match, as("b"), 0).draw!.choices).toBeNull();
        expect(engine.act(match, as("b"), { type: "pick", choice: 0 }, 0)).toBeNull();
    });

    it("picks a word for a drawer who does not", () => {
        const next = engine.tick(started(), 15_000, first)!;
        expect(next.draw!.stage).toBe("drawing");
    });

    it("lets everyone draw once a round, then ranks them", () => {
        let match = started(["a", "b"], { rounds: "2", hints: false });
        const drawers: string[] = [];
        let now = 0;
        while (match.phase !== "over") {
            if (match.draw!.stage === "choosing") drawers.push(match.draw!.drawer);
            now = match.deadline!;
            match = engine.tick(match, now, first)!;
        }
        expect(drawers).toEqual(["a", "b", "a", "b"]);
        expect(match.draw!.winners).toEqual([0, 1]);
    });

    it("goes on without a drawer who leaves, and stops with one player left", () => {
        const match = engine.act(drawing(), as("a"), { type: "kick", playerId: "a" }, 1);
        expect(match).toBeNull();
        const gone = engine.act(drawing(), { host: true, playerId: null }, {
            type: "kick",
            playerId: "a"
        }, 1)!;
        expect(gone.draw!.drawer).toBe("b");
        const alone = engine.act(gone, { host: true, playerId: null }, {
            type: "kick",
            playerId: "c"
        }, 2)!;
        expect([alone.phase, alone.draw]).toEqual(["lobby", null]);
    });

    it("seats somebody who arrives late", () => {
        const match = engine.joinMatch(drawing(), { id: "d", name: "d" }, 1)!;
        expect(match.draw!.stage).toBe("drawing");
        expect(match.players).toHaveLength(4);
    });
});

describe("guessing", () => {
    it("scores a faster guess higher, and the drawer for each", () => {
        const match = drawing();
        const early = engine.guessWord(match, "b", word(match), 1000).next!;
        const late = engine.guessWord(early, "c", word(match), 70_000).next!;
        const [a, b, c] = late.players.map((player) => player.score);
        expect(b).toBeGreaterThan(c!);
        expect(c).toBeGreaterThan(100);
        expect(a).toBe(100);
        // Everyone has it: the turn closes and the word is shown
        expect(late.draw!.stage).toBe("reveal");
        expect(engine.viewFor(late, as("c"), 70_000).draw!.word).toBe(match.draw!.word);
    });

    it("keeps the word from those who have not guessed it", () => {
        const match = drawing();
        const view = engine.viewFor(match, as("b"), 0).draw!;
        expect(view.word).toBeNull();
        expect(view.mask!.en).toMatch(/^[_ -]+$/);
        const next = engine.guessWord(match, "b", word(match), 1000).next!;
        expect(engine.viewFor(next, as("b"), 1000).draw!.word).toBe(match.draw!.word);
        expect(engine.viewFor(next, as("c"), 1000).draw!.word).toBeNull();
    });

    it("hides what would give the word away, without scoring it twice", () => {
        const match = drawing();
        const said = word(match);
        expect(engine.guessWord(match, "b", "nothing like it", 1)).toEqual({
            open: true,
            next: null
        });
        expect(engine.guessWord(match, "b", `is it ${said}?`, 1)).toEqual({
            open: false,
            next: null
        });
        expect(engine.guessWord(match, "a", "a hint", 1).open).toBe(false);
        const next = engine.guessWord(match, "b", said, 1).next!;
        expect(engine.guessWord(next, "b", said, 2)).toEqual({ open: false, next: null });
    });

    it("ignores case, accents, spaces and hyphens, in either language", () => {
        expect(judgeGuess("  LEÓN ", ["lion", "león"])).toBe("exact");
        expect(judgeGuess("leon", ["lion", "león"])).toBe("exact");
        expect(judgeGuess("Ice-Cream", ["ice cream", "helado"])).toBe("exact");
        expect(judgeGuess("tiger", ["lion", "león"])).toBe("miss");
    });
});

describe("hints", () => {
    it("opens letters as time goes, never most of the word", () => {
        expect(maskWord("ice cream", [], 0)).toBe("___ _____");
        expect(maskWord("ice cream", [0, 1, 2], 1)).toBe("i__ _____");
        expect([...maskWord("cat", [0, 1, 2], 3)].filter((each) => each === "_")).toHaveLength(2);
    });

    it("comes on the clock, and not where the rules say no", () => {
        const match = drawing();
        expect(match.deadline).toBe(36_000);
        expect(engine.tick(match, 36_000)!.draw!.hints).toBe(1);
        expect(drawing(undefined, { hints: false }).deadline).toBe(80_000);
    });
});

describe("words", () => {
    it("translates every built-in word", () => {
        expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
        for (const ref of BUILT_IN_WORDS) {
            expect(wordText(ref, "en"), ref).toBeTruthy();
            expect(wordText(ref, "es"), ref).not.toBe(ref.split(".")[1] === "pizza" ? "" : ref);
        }
    });

    it("plays the host's own words alone once there are enough", () => {
        const match = opened(undefined, { customOnly: true });
        expect(engine.act(match, HOST, { type: "start" }, 0)).toBeNull();
        const listed = engine.act(
            match,
            HOST,
            { type: "words", words: ["kayak", "maracas", "igloo"] },
            0
        )!;
        const begun = engine.act(listed, HOST, { type: "start" }, 0, first)!;
        expect(begun.draw!.choices).toEqual(["=kayak", "=maracas", "=igloo"]);
        expect(engine.viewFor(listed, as("b"), 0).draw!.own).toBeNull();
    });

    it("refuses a word that is not one", () => {
        for (const words of [["x"], ["<b>"], ["a".repeat(31)]])
            expect(actionSchema.safeParse({ type: "words", words }).success).toBe(false);
    });
});

describe("the canvas", () => {
    const line = { do: "line" as const, id: 1, color: 1, size: 1, points: [1, 2] };

    it("extends a stroke, undoes and brings back a cleared drawing", () => {
        const one = applyInk([], line)!;
        const longer = applyInk(one, { ...line, points: [3, 4] })!;
        expect(longer).toEqual([{ ...line, points: [1, 2, 3, 4] }]);
        const cleared = applyInk(longer, { do: "clear" })!;
        expect(applyInk(cleared, { do: "clear" })).toBeNull();
        expect(applyInk(cleared, { do: "undo" })).toEqual(longer);
        expect(applyInk([], { do: "undo" })).toBeNull();
    });

    it("is bounded", () => {
        const full: InkOp[] = Array.from({ length: MAX_OPS }, (_, id) => ({ ...line, id }));
        expect(applyInk(full, { ...line, id: MAX_OPS })).toBeNull();
        const send = (points: number[]) =>
            actionSchema.safeParse({ type: "ink", turn: 1, change: { ...line, points } }).success;
        expect(send([1, 2])).toBe(true);
        expect(send([1])).toBe(false);
        expect(send([1, 751])).toBe(false);
        expect(send(new Array(402).fill(1))).toBe(false);
    });

    it("takes ink from the drawer, for the turn it is", () => {
        const match = drawing();
        const ink = { type: "ink" as const, turn: 1, change: line };
        expect(engine.act(match, as("b"), ink, 1)).toBeNull();
        expect(engine.act(match, as("a"), { ...ink, turn: 2 }, 1)).toBeNull();
        expect(engine.act(match, as("a"), ink, 1)!.draw!.ops).toHaveLength(1);
    });
});
