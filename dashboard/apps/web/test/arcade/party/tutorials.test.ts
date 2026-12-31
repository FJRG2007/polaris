/** Every tutorial step against the real rules, and how the tutorial walks them. */

import { describe, expect, it } from "vitest";
import en from "../../../../arcade/messages/en-US/games.json";
import es from "../../../../arcade/messages/es-ES/games.json";
import * as engine from "../../../../arcade/src/lib/party/engine";
import { seaReport } from "../../../../arcade/src/lib/party/rules/sea";
import * as walk from "../../../../arcade/src/screens/kit/party/tutorial-engine";
import { PARTY_KINDS, type PartyKind } from "../../../../arcade/src/lib/party/schema";
import {
    TUTORIALS,
    hasTutorial,
    TUTORIAL_FLEET,
    type TutorialText
} from "../../../../arcade/src/lib/party/tutorials";

const NOW = 1_000_000;
const TEXT: TutorialText = {
    you: "You",
    rival: "Computer",
    quiz: {
        title: "T",
        questions: [
            { text: "Q?", options: ["a", "b", "c", "d"], correct: [1], seconds: 60, image: null }
        ]
    }
};

/** The match once the step's move is made. */
function solved(kind: PartyKind, id: string): engine.Match {
    const steps = TUTORIALS[kind]!;
    const index = steps.findIndex((step) => step.id === id);
    const state = walk.openStep(steps, index, TEXT, NOW);
    const next = walk.attempt(state, steps[index]!, steps[index]!.move);
    expect(next.done, `${kind}/${id}`).toBe(true);
    return next.match!;
}

describe("tutorial steps", () => {
    it.each(PARTY_KINDS.filter(hasTutorial))("%s: every step is legal and worded in both languages", (kind) => {
        for (const step of TUTORIALS[kind]!) {
            expect(step.targets.length).toBeGreaterThan(0);
            expect(solved(kind, step.id)).toBeTruthy();
            for (const messages of [en, es]) {
                const words = (
                    (messages.party.tutorial.steps as Record<string, unknown>)[kind] as Record<
                        string,
                        { text: string; done: string }
                    >
                )[step.id];
                expect(words?.text, `${kind}/${step.id}`).toBeTruthy();
                expect(words?.done, `${kind}/${step.id}`).toBeTruthy();
            }
        }
    });

    it("leaves each game as its step says", () => {
        expect(solved("three", "mark").board[4]).toBe(0);
        expect(solved("three", "win")).toMatchObject({ winner: 0, line: [0, 1, 2] });
        expect(solved("four", "drop").board[38]).toBe(0);
        expect(solved("four", "win").winner).toBe(0);

        expect(solved("sea", "place").phase).toBe("playing");
        expect(solved("sea", "shot").strike).toMatchObject({ hit: true, sank: false });
        expect(solved("sea", "sonar").pings[0].at(-1)).toMatchObject({ found: true });
        const torpedo = solved("sea", "torpedo").strike!;
        expect(torpedo.hit).toBe(true);
        expect(torpedo.cells).toEqual([20, 21, 22, 23]);
        const bombed = solved("sea", "bomb");
        expect(seaReport(TUTORIAL_FLEET, bombed.shots[0]).sunk).toHaveLength(3);

        expect(solved("gomoku", "stone").position!.cells[112]).toBe(0);
        expect(solved("gomoku", "five").winner).toBe(0);
        expect(solved("reversi", "flip").position!.cells[27]).toBe(0);
        expect(solved("reversi", "corner").position!.cells.slice(0, 4)).toEqual([0, 0, 0, 0]);

        expect(solved("checkers", "move").position!.cells[33]).toBe(0);
        expect(solved("checkers", "capture").position!.cells[35]).toBe(-1);
        expect(solved("checkers", "king").position!.cells[1]).toBe(2);

        expect(solved("dots", "line").position!.cells[12]).toBe(0);
        const box = solved("dots", "box");
        expect(box.position!.boxes[0]).toBe(0);
        expect(box.turn).toBe(0);

        expect(solved("mancala", "sow").position!.cells.slice(0, 5)).toEqual([0, 5, 5, 5, 5]);
        expect(solved("mancala", "again").turn).toBe(0);
        expect(solved("mancala", "capture").position!.event).toBe("capture");

        const answered = solved("quiz", "answer");
        expect(answered.phase).toBe("reveal");
        expect(answered.players[0]!.score).toBeGreaterThan(900);
        expect(solved("quiz", "score").phase).toBe("over");

        const pawns = (kind: PartyKind, id: string) => solved(kind, id).race!.pawns;
        expect(pawns("parchis", "leave")[0]![0]).toBe(0);
        expect(pawns("parchis", "move")[0]![0]).toBe(3);
        expect(pawns("parchis", "capture")[1]![0]).toBe(-1);
        expect(solved("parchis", "capture").race!.bonus).toEqual([20]);
        expect(pawns("parchis", "bonus")[0]![0]).toBe(25);
        expect(solved("parchis", "safe").race!.events).not.toContain("capture");
        expect(pawns("parchis", "safe")[1]![0]).toBe(41);
        expect(pawns("parchis", "barrier")[0]!.slice(0, 2)).toEqual([10, 10]);
        expect(solved("parchis", "goal").race!.events).toContain("home");

        expect(pawns("goose", "roll")[0]).toEqual([3]);
        expect(pawns("goose", "goose")[0]).toEqual([9]);
        expect(pawns("goose", "bridge")[0]).toEqual([12]);
        expect(solved("goose", "inn").race!.skips[0]).toBe(1);
        expect(solved("goose", "prison").race!.skips[0]).toBe(2);
        expect(pawns("goose", "death")[0]).toEqual([1]);
        expect(solved("goose", "finish").race!.winner).toBe(0);

        const san = (id: string) => solved("chess", id).chess!.san.at(-1);
        expect(["pawn", "knight", "bishop", "capture", "check", "castling"].map(san)).toEqual(
            ["e4", "Nf3", "Bc4", "exd5", "Bb5+", "O-O"]
        );
        expect(["enPassant", "promotion", "mate"].map(san)).toEqual(["exd6", "gxh8=Q", "Qxf7#"]);
        expect(solved("chess", "mate")).toMatchObject({ phase: "over", winner: 0 });
    });
});

describe("walking a tutorial", () => {
    const steps = TUTORIALS.four!;

    it("hints at a wrong move and leaves the game as it was", () => {
        const state = walk.openStep(steps, 0, TEXT, NOW);
        const wrong = walk.attempt(state, steps[0]!, { type: "move", move: 0 });
        expect(wrong).toMatchObject({ done: false, misses: 1 });
        expect(wrong.match).toBe(state.match);
        const right = walk.attempt(wrong, steps[0]!, steps[0]!.move);
        expect(right.done).toBe(true);
        // A finished step takes nothing more
        expect(walk.attempt(right, steps[0]!, { type: "move", move: 1 })).toBe(right);
        expect(walk.missed(right)).toBe(right);
    });

    it("tells a shot from another weapon at the same cell", () => {
        const sea = TUTORIALS.sea!;
        const index = sea.findIndex((step) => step.id === "torpedo");
        const state = walk.openStep(sea, index, TEXT, NOW);
        const plain = { type: "shoot", cell: 29, weapon: "shot" } as const;
        expect(walk.attempt(state, sea[index]!, plain).done).toBe(false);
    });

    it("refuses another piece at a promotion", () => {
        const chess = TUTORIALS.chess!;
        const index = chess.findIndex((step) => step.id === "promotion");
        const state = walk.openStep(chess, index, TEXT, NOW);
        const knight = { type: "move", move: 54 * 64 + 63, promotion: "n" } as const;
        expect(walk.attempt(state, chess[index]!, knight).done).toBe(false);
    });

    it("ends after the last step", () => {
        expect(walk.openStep(steps, steps.length, TEXT, NOW).match).toBeNull();
    });
});
