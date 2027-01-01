import { describe, expect, it } from "vitest";
import { recommendScore, surveyAnswers, surveyDefinitionSchema } from "./surveys.js";

const { questions } = surveyDefinitionSchema.parse({
    questions: [
        { id: "a", kind: "rating", text: "How was it?" },
        { id: "b", kind: "recommend", text: "Would you recommend us?" },
        { id: "c", kind: "choice", text: "Which one?", options: ["One", "Two"] },
        { id: "d", kind: "choices", text: "Which ones?", options: ["One", "Two", "Three"] },
        { id: "e", kind: "text", text: "Anything else?", required: false }
    ]
});

describe("what a page sends back", () => {
    it("is kept when it fits the question", () => {
        const given = { a: 5, b: 0, c: "Two", d: ["Three", "One"], e: "  Nice " };
        expect(surveyAnswers(questions, given)).toEqual({
            a: 5,
            b: 0,
            c: "Two",
            d: ["One", "Three"],
            e: "Nice"
        });
    });

    it("is dropped when nobody asked it, or it is no answer to that", () => {
        const given = { a: 6, b: 2.5, c: "Nine", d: ["Nine"], e: " ", z: "x" };
        expect(surveyAnswers(questions, given)).toEqual({});
        expect(surveyAnswers(questions, { a: "5", c: 1, d: "One", e: 3 })).toEqual({});
    });
});

it("refuses two questions with one id, and a list with a repeated option", () => {
    const text = { id: "a", kind: "text", text: "?" };
    expect(surveyDefinitionSchema.safeParse({ questions: [text, text] }).success).toBe(false);
    const twice = { id: "a", kind: "choice", text: "?", options: ["One", "One "] };
    expect(surveyDefinitionSchema.safeParse({ questions: [twice] }).success).toBe(false);
});

it("scores recommendations from -100 to 100", () => {
    const score = (...counts: [number, number][]) => recommendScore(new Map(counts));
    expect(score([10, 5], [9, 1], [8, 2], [3, 2])).toBe(40);
    expect(score([0, 3])).toBe(-100);
    expect(score()).toBeNull();
});
