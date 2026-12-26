import { describe, expect, it } from "vitest";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { quizPoints } from "../../../../arcade/src/lib/party/rules/quiz";
import { nicknameSchema, quizSchema, type Quiz } from "../../../../arcade/src/lib/party/schema";

const quiz: Quiz = {
    title: "Capitals",
    questions: [
        { text: "One?", options: ["yes", "no"], correct: [0], seconds: 10, image: null },
        { text: "Two?", options: ["a", "b", "c"], correct: [1, 2], seconds: 10, image: null }
    ]
};
const host = { host: true, playerId: null };
const next = (phase: "question" | "reveal", index: number) => ({
    type: "next" as const,
    phase,
    index
});
const player = (id: string) => ({ host: false, playerId: id });

function started(turns = false) {
    let match = engine.createMatch("quiz", { quiz, turns });
    match = engine.joinMatch(match, { id: "a", name: "Ana" })!;
    match = engine.joinMatch(match, { id: "b", name: "Ben" })!;
    return engine.act(match, host, { type: "start" }, 1_000)!;
}

describe("quiz scoring", () => {
    it("pays a right answer more the sooner it comes, and a wrong one nothing", () => {
        expect(quizPoints(true, 0, 10_000)).toBe(1000);
        expect(quizPoints(true, 5_000, 10_000)).toBe(750);
        expect(quizPoints(true, 20_000, 10_000)).toBe(500);
        expect(quizPoints(false, 0, 10_000)).toBe(0);
    });
});

describe("a quiz match", () => {
    it("closes a question once everyone answered, once each", () => {
        let match = started();
        match = engine.act(match, player("a"), { type: "answer", choice: 0 }, 1_000)!;
        expect(engine.act(match, player("a"), { type: "answer", choice: 1 }, 2_000)).toBeNull();
        match = engine.act(match, player("b"), { type: "answer", choice: 1 }, 2_000)!;
        expect(match.phase).toBe("reveal");
        expect(match.players.map((each) => each.score)).toEqual([1000, 0]);
    });

    it("tells nobody the right answer or the points while it is open", () => {
        const match = engine.act(started(), player("a"), { type: "answer", choice: 0 }, 1_000)!;
        const seen = engine.viewFor(match, player("b"), 2_000);
        expect(seen.question!.correct).toBeNull();
        expect(seen.question!.counts).toBeNull();
        expect(seen.players[0]!.score).toBe(0);
        expect(JSON.stringify(seen)).not.toContain('"correct":[');
    });

    it("closes on time, refuses a late answer and goes to the end", () => {
        let match = started();
        expect(engine.tick(match, 5_000)).toBeNull();
        expect(engine.act(match, player("a"), { type: "answer", choice: 0 }, 12_000)).toBeNull();
        match = engine.tick(match, 11_000)!;
        expect(match.phase).toBe("reveal");
        match = engine.act(match, host, next("reveal", 0), 20_000)!;
        match = engine.act(match, player("a"), { type: "answer", choice: 2 }, 20_000)!;
        match = engine.act(match, host, next("question", 1), 21_000)!;
        match = engine.act(match, host, next("reveal", 1), 22_000)!;
        expect(match.phase).toBe("over");
        expect(match.players[0]!.score).toBe(1000);
    });

    it("lets only the host run it", () => {
        const match = started();
        expect(engine.act(match, player("a"), next("question", 0), 2_000)).toBeNull();
        expect(engine.act(match, player("a"), { type: "kick", playerId: "b" }, 2_000)).toBeNull();
        expect(engine.act(match, host, { type: "answer", choice: 0 }, 2_000)).toBeNull();
    });

    it("moves on only from the step the host was looking at, and not twice at once", () => {
        const open = started();
        const closed = engine.tick(open, 11_000)!;
        // "Close answers", pressed as the clock closed them
        expect(engine.act(closed, host, next("question", 0), 12_000)).toBeNull();
        expect(engine.act(closed, host, next("reveal", 0), 11_100)).toBeNull();
        const second = engine.act(closed, host, next("reveal", 0), 12_000)!;
        expect(second.phase).toBe("question");
        expect(engine.act(second, host, next("question", 1), 12_100)).toBeNull();
        expect(engine.act(second, host, next("question", 1), 13_000)!.phase).toBe("reveal");
    });

    it("closes the question when the one still to answer leaves or is removed", () => {
        const waiting = engine.act(started(), player("a"), { type: "answer", choice: 0 }, 2_000)!;
        const left = engine.act(waiting, player("b"), { type: "leave" }, 3_000)!;
        const removed = engine.act(waiting, host, { type: "kick", playerId: "b" }, 3_000)!;
        for (const match of [left, removed]) {
            expect(match.phase).toBe("reveal");
            expect(match.players).toHaveLength(1);
        }
        expect(engine.act(waiting, host, { type: "leave" }, 3_000)).toBeNull();
    });

    it("sends a phone the first few and itself, however full the room", () => {
        let match = engine.createMatch("quiz", { quiz });
        for (let index = 0; index < 60; index++)
            match = engine.joinMatch(match, { id: `p${index}`, name: `P${index}` })!;
        const last = player("p59");
        const names = () => engine.viewFor(match, last, 2_000).players.map((each) => each.id);
        expect(names()).toHaveLength(engine.STANDINGS + 1);
        match = engine.act(match, host, { type: "start" }, 1_000)!;
        expect(names()).toEqual(["p59"]);
        match = engine.act(match, player("p30"), { type: "answer", choice: 0 }, 1_000)!;
        match = engine.tick(match, 20_000)!;
        const seen = engine.viewFor(match, last, 20_000);
        expect(seen.players[0]!.id).toBe("p30");
        expect(seen.players.at(-1)!.id).toBe("p59");
        expect(seen.players).toHaveLength(engine.STANDINGS + 1);
        expect(seen.you.place).toBe(60);
        expect(seen.playerCount).toBe(60);
        expect(engine.viewFor(match, host, 20_000).players).toHaveLength(60);
    });

    it("on one device asks one player at a time, hiding the question until ready", () => {
        let match = started(true);
        expect(engine.viewFor(match, player("a"), 0).question!.options).toEqual([]);
        match = engine.act(match, player("a"), { type: "ready" }, 50_000)!;
        expect(engine.act(match, player("b"), { type: "answer", choice: 0 }, 50_000)).toBeNull();
        match = engine.act(match, player("a"), { type: "answer", choice: 0 }, 50_000)!;
        expect(match.deadline).toBeNull();
        match = engine.act(match, player("b"), { type: "ready" }, 60_000)!;
        match = engine.tick(match, 70_000)!;
        expect(match.phase).toBe("reveal");
    });
});

describe("quiz input", () => {
    it("refuses a question with no right answer or one past its options", () => {
        const broken = (correct: number[]) =>
            quizSchema.safeParse({ ...quiz, questions: [{ ...quiz.questions[0]!, correct }] })
                .success;
        expect(broken([])).toBe(false);
        expect(broken([2])).toBe(false);
        expect(broken([0, 0])).toBe(false);
        expect(broken([0, 1])).toBe(true);
    });

    it("refuses an image that is not a png, jpeg or webp data address", () => {
        for (const image of ["https://example.com/a.png", "data:image/svg+xml;base64,PHN2Zz4="])
            expect(
                quizSchema.safeParse({ ...quiz, questions: [{ ...quiz.questions[0]!, image }] })
                    .success
            ).toBe(false);
    });

    it("cleans a nickname before checking it", () => {
        expect(nicknameSchema.parse("  Ana \u202e  B ")).toBe("Ana B");
        expect(nicknameSchema.safeParse(" \u200b ").success).toBe(false);
        expect(nicknameSchema.safeParse("x".repeat(21)).success).toBe(false);
    });
});
