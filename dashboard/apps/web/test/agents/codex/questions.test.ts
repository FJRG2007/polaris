import { describe, expect, it } from "vitest";
import { codexAnswers, codexQuestions } from "@/lib/agents/codex/questions";

const option = (label: string) => ({ label, description: `${label} it` });
const ASKED = {
    threadId: "thr",
    turnId: "turn",
    itemId: "item",
    isBlocking: true,
    autoResolutionMs: null,
    questions: [
        { id: "q1", header: "Store", question: "Which one?", isOther: true, isSecret: false, options: [option("Keep"), option("Drop")] },
        { id: "q2", header: "", question: "Which one?", isOther: false, isSecret: false, options: [option("Yes")] }
    ]
};

describe("a question Codex asks", () => {
    it("is the card's, two alike told apart", () => {
        const asked = codexQuestions(ASKED)!;
        expect(asked.questions.map((question) => question.question)).toEqual(["Which one?", "Which one? (2)"]);
        expect(asked.questions[0]).toMatchObject({ header: "Store", multiSelect: false });
    });

    it("is answered by its id", () => {
        const asked = codexQuestions(ASKED)!;
        expect(codexAnswers(asked, "allow", { answers: { "Which one?": "Keep", "Which one? (2)": " " } })).toEqual({
            answers: { q1: { answers: ["Keep"] }, q2: { answers: [] } }
        });
        expect(codexAnswers(asked, "deny", { feedback: "Nobody is available." })).toEqual({
            answers: { q1: { answers: ["Nobody is available."] }, q2: { answers: [] } }
        });
        expect(codexAnswers(asked, "expired", null).answers.q1).toEqual({ answers: [] });
    });

    it("is not put for a secret or with nothing to pick", () => {
        const [first] = ASKED.questions;
        expect(codexQuestions({ questions: [{ ...first, isSecret: true }] })).toBeNull();
        expect(codexQuestions({ questions: [{ ...first, options: null }] })).toBeNull();
    });
});
