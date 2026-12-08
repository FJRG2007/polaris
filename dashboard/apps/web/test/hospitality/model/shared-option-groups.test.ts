/**
 * Shared option groups (Square's modifier sets, Toast's shared modifier
 * groups): which ones a product offers when its category lends some too, and
 * what a product's list becomes when groups are added and taken off in bulk.
 */

import { describe, expect, it } from "vitest";
import { nextSets, setRefsOf } from "@polaris-app/hospitality/src/model/modifiers";

describe("shared option groups", () => {
    it("offers the product's own groups first, then its category's, each once", () => {
        expect(setRefsOf({ modifierSets: ["sauces"], category: { modifierSets: ["sides", "sauces"] } })).toEqual(["sauces", "sides"]);
        expect(setRefsOf({ modifierSets: null, category: { modifierSets: ["sides"] } })).toEqual(["sides"]);
        expect(setRefsOf({ modifierSets: ["sauces"], category: null })).toEqual(["sauces"]);
        expect(setRefsOf({})).toEqual([]);
    });

    it("adds groups after the ones a product has and takes others off, keeping order", () => {
        expect(nextSets(["sauces", "sides"], ["doneness", "sauces"], ["sides"])).toEqual(["sauces", "doneness"]);
        expect(nextSets([], ["sides"])).toEqual(["sides"]);
        expect(nextSets(["sauces"], [], ["sauces"])).toEqual([]);
        expect(nextSets(["sauces"])).toEqual(["sauces"]);
    });
});
