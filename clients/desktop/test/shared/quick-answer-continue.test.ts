import { describe, expect, it } from "vitest";
import { continueQuery, quickAnswer, withAnswer } from "@/shared/quick-answer";

describe("carrying on from an answer", () => {
    it("starts the next step from the answer when an operator follows a sum", () => {
        expect(continueQuery("2*3", "2*3*", "6", true)).toBe("6 *");
        expect(continueQuery("2+3", "2+3-", "5", true)).toBe("5 -");
        expect(continueQuery("2*3", "2*3+", "6", true)).toBe("6 +");
        expect(continueQuery("2*3", "2*3/", "6", true)).toBe("6 /");
        expect(continueQuery("2*3", "2*3^", "6", true)).toBe("6 ^");
        expect(continueQuery("(2+3)", "(2+3)x", "5", true)).toBe("5 x");
        expect(continueQuery("2+3*2", "2+3*2+", "8", true)).toBe("8 +");
    });

    it("leaves the key as text when it is not a continuation", () => {
        expect(continueQuery("2+3", "2+3*", "5", false)).toBeNull();
        expect(continueQuery("2+3", "2+3*", null, true)).toBeNull();
        expect(continueQuery("2+3", "2+3a", "5", true)).toBeNull();
        expect(continueQuery("2+3", "2+3*4", "5", true)).toBeNull();
        expect(continueQuery("2+3", "2+3 ", "5", true)).toBeNull();
        expect(continueQuery("2+", "2++", "5", true)).toBeNull();
        expect(continueQuery("5 km to mi", "5 km to mi+", "3.1", true)).toBeNull();
        expect(continueQuery("2+3", "2+3*", "5 EUR", true)).toBeNull();
    });

    it("does not bind a tighter operator across a lower step", () => {
        expect(continueQuery("2+3", "2+3*", "5", true)).toBeNull();
    });
});

describe("ans", () => {
    it("means the last answer in brackets", () => {
        expect(withAnswer("ans * 2", "5")).toBe("(5) * 2");
        expect(withAnswer("Ans+ans", "-1.5")).toBe("(-1.5)+(-1.5)");
        expect(withAnswer("answer", "5")).toBe("answer");
        expect(withAnswer("ans", null)).toBe("ans");
        expect(withAnswer("ans", "5; rm")).toBe("ans");
    });

    it("is answered through the calculator", () => {
        expect(quickAnswer("ans * 2", { ans: "21" })?.value).toBe("42");
        expect(quickAnswer("ans * 2", { ans: "21" })?.label).toBe("ans * 2");
        expect(quickAnswer("ans * 2")).toBeNull();
    });
});
