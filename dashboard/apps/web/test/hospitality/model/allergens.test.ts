/**
 * Allergies are stored as the regulation's keys, each once and in its order,
 * and a dish is flagged only for what it contains that the guests avoid.
 */

import { describe, expect, it } from "vitest";
import { allergenClash, allergenList } from "@polaris-app/hospitality/src/model/allergens";
import { allergiesInput } from "@polaris-app/hospitality/src/model/order-schemas";

const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";

describe("allergenList", () => {
    it("keeps known keys once, in the regulation's order", () => {
        expect(allergenList(["milk", "gluten", "milk", "bacon", 3])).toEqual(["gluten", "milk"]);
        expect(allergenList([])).toEqual([]);
    });
});

describe("allergenClash", () => {
    it("names only what the dish contains and the guests avoid", () => {
        expect(allergenClash(["gluten", "milk", "eggs"], ["milk", "nuts", "gluten"])).toEqual(["gluten", "milk"]);
        expect(allergenClash(["gluten"], [])).toEqual([]);
        expect(allergenClash([], ["nuts"])).toEqual([]);
    });
});

describe("allergiesInput", () => {
    it("stores the list in one order, so the same choice is never a change", () => {
        expect(allergiesInput.parse({ orderId: ORDER, allergies: ["nuts", "gluten", "nuts"] }).allergies).toEqual(["gluten", "nuts"]);
    });

    it("refuses a word that is not an allergen", () => {
        expect(allergiesInput.safeParse({ orderId: ORDER, allergies: ["bacon"] }).success).toBe(false);
    });
});
