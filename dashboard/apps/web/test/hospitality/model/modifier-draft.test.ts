/**
 * Sizes and extras as the product dialog edits them: what saves, what the
 * dialog refuses, and that a saved group comes back the same.
 */

import { describe, expect, it } from "vitest";
import { checkDrafts, parseDelta, toDrafts, toGroups, type GroupDraft } from "@polaris-app/hospitality/src/model/modifier-draft";
import { chooseModifiers } from "@polaris-app/hospitality/src/model/modifiers";
import { modifierGroupSchema } from "@polaris-app/hospitality/src/model/schemas";

const typed = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");
const sizes: GroupDraft = {
    id: "size",
    name: " Tamaño ",
    required: true,
    max: 1,
    options: [
        { id: "cana", name: "Caña", price: "" },
        { id: "doble", name: "Doble", price: "0,80" },
        { id: "jarra", name: "Jarra", price: "1,50" }
    ]
};
const extras: GroupDraft = { id: "extras", name: "Extras", required: false, max: 9, options: [{ id: "queso", name: "Queso", price: "0,50" }, { id: "bacon", name: "Bacon", price: "1" }] };

describe("modifier drafts", () => {
    it("reads a price change in cents, a minus as cheaper, and refuses what is not a price", () => {
        expect(parseDelta("")).toBe(0);
        expect(parseDelta("0,50")).toBe(50);
        expect(parseDelta("-1.20")).toBe(-120);
        expect(parseDelta("abc")).toBeNull();
        expect(parseDelta("5000")).toBeNull();
    });

    it("saves sizes as one required choice and extras as up to their count", () => {
        const groups = toGroups([sizes, extras]);
        expect(groups[0]).toEqual({ id: "size", name: "Tamaño", min: 1, max: 1, options: [{ id: "cana", name: "Caña", price: 0 }, { id: "doble", name: "Doble", price: 80 }, { id: "jarra", name: "Jarra", price: 150 }] });
        expect(groups[1]).toMatchObject({ min: 0, max: 2 });
        for (const g of groups) expect(modifierGroupSchema.safeParse(g).success).toBe(true);
    });

    it("gives the order screen groups it can satisfy: a size is required, extras optional", () => {
        const groups = toGroups([sizes, extras]);
        expect(chooseModifiers(groups, []).ok).toBe(false);
        expect(chooseModifiers(groups, ["jarra", "queso", "bacon"])).toEqual({ ok: true, modifiers: [{ id: "jarra", name: "Jarra", price: 150 }, { id: "queso", name: "Queso", price: 50 }, { id: "bacon", name: "Bacon", price: 100 }] });
        expect(chooseModifiers(groups, ["cana", "doble"]).ok).toBe(false);
    });

    it("names the field that stops the save", () => {
        const check = checkDrafts([
            { ...sizes, name: "" },
            { ...extras, options: [{ id: "a", name: "Queso", price: "x" }, { id: "b", name: "queso", price: "" }, { id: "c", name: " ", price: "" }] },
            { ...extras, id: "e", options: [] }
        ]);
        expect(check.ok).toBe(false);
        expect(check.groups.map((g) => g.group)).toEqual(["name", null, "options"]);
        expect(check.groups[1]!.options).toEqual(["price", "repeated", "name"]);
        expect(checkDrafts([sizes, extras]).ok).toBe(true);
    });

    it("brings a saved group back unchanged, ids kept", () => {
        const saved = toGroups([sizes, extras, { ...extras, id: "small", required: false, max: 1, options: [{ id: "s", name: "Pequeña", price: "-0,30" }] }]);
        expect(toGroups(toDrafts(saved, typed))).toEqual(saved);
    });
});
