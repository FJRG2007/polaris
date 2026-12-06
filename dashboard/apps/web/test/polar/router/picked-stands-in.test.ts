/**
 * Whether a model picked by hand may hand its turn to another model, and the
 * model the composer moves to once another one answered for it.
 */

import { describe, expect, it } from "vitest";
import { automaticChoice, type ModelChoice } from "@/lib/polar/shared";
import { choiceAfterAnswer, pickedStandsIn } from "@/lib/polar/turn-fallback";

const picked: ModelChoice = { kind: "language", provider: "venice", model: "deepseek-v4.1-flash", intelligence: "balanced", payer: "own" };

describe("pickedStandsIn", () => {
    it("keeps a picked model to itself unless the person lets it fall back", () => {
        expect(pickedStandsIn({}, false)).toBe(false);
        expect(pickedStandsIn({}, true)).toBe(true);
    });

    it("follows configured routing a caller asked for, and never an exact pick", () => {
        expect(pickedStandsIn({ fallBack: true }, false)).toBe(true);
        expect(pickedStandsIn({ exact: true }, true)).toBe(false);
        expect(pickedStandsIn({ exact: true, fallBack: true }, true)).toBe(false);
    });
});

describe("choiceAfterAnswer", () => {
    it("moves a pinned composer to the model that answered", () => {
        expect(choiceAfterAnswer(picked, { provider: "mistral", model: "ministral-3-14b" })).toEqual({
            ...picked,
            provider: "mistral",
            model: "ministral-3-14b",
            payer: null
        });
    });

    it("stays when the picked model answered, nothing stood in, or the shape is not a model", () => {
        expect(choiceAfterAnswer(picked, { provider: "venice", model: "deepseek-v4.1-flash" })).toBeNull();
        expect(choiceAfterAnswer(picked, undefined)).toBeNull();
        expect(choiceAfterAnswer(picked, { provider: 1, model: "x" })).toBeNull();
        expect(choiceAfterAnswer(picked, { provider: "", model: "x" })).toBeNull();
        expect(choiceAfterAnswer(null, { provider: "mistral", model: "m" })).toBeNull();
    });

    it("leaves Automatic alone: standing in is what it does", () => {
        expect(choiceAfterAnswer(automaticChoice(), { provider: "mistral", model: "ministral-3-14b" })).toBeNull();
    });
});
