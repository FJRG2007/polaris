/**
 * Extras the way bars sell them: the same option twice ("double meat"), the
 * first picks free, a group that only opens after an option (the cooking
 * point of the beef), removals at no charge, an option sold out at the venue,
 * a price of its own in an area or venue, shared groups, and how a station
 * reads the result. Groups saved before these existed price as they did.
 */

import { describe, expect, it } from "vitest";
import {
    chooseModifiers,
    countOf,
    idsOfChosen,
    modifierLabel,
    openGroups,
    optionAllergens,
    stationLabels,
    stepModifier,
    repriceChosen,
    toggleModifier,
    withShared,
    type ModifierChoiceGroup
} from "@polaris-app/hospitality/src/model/modifiers";
import { lineTotal } from "@polaris-app/hospitality/src/model/pricing";
import { modifierGroupSchema } from "@polaris-app/hospitality/src/model/schemas";
import { checkDrafts, toDrafts, toGroups } from "@polaris-app/hospitality/src/model/modifier-draft";

const AREA = "0196f1d2-0000-7000-8000-0000000000a1";
const VENUE = "0196f1d2-0000-7000-8000-0000000000a2";

const extras: ModifierChoiceGroup = {
    id: "extras",
    name: "Extras",
    min: 0,
    max: 4,
    repeat: true,
    options: [
        { id: "meat", name: "Extra meat", price: 100, station: "grill", allergens: [] },
        { id: "egg", name: "Egg", price: 100, allergens: ["eggs"] },
        { id: "fries", name: "Fries", price: 250, station: "fryer" }
    ]
};
const without: ModifierChoiceGroup = { id: "without", name: "Without", min: 0, max: 3, options: [{ id: "onion", name: "onion", price: 50, remove: true }, { id: "pickle", name: "pickle", price: 0, remove: true }] };
const patty: ModifierChoiceGroup = { id: "patty", name: "Patty", min: 1, max: 1, options: [{ id: "beef", name: "Beef", price: 0 }, { id: "veggie", name: "Veggie", price: 50 }] };
const point: ModifierChoiceGroup = { id: "point", name: "Cooking", min: 1, max: 1, when: "beef", options: [{ id: "rare", name: "Rare", price: 0 }, { id: "done", name: "Well done", price: 0 }] };
const sauces: ModifierChoiceGroup = { id: "sauces", name: "Sauces", min: 0, max: 4, free: 2, options: [{ id: "bbq", name: "BBQ", price: 50 }, { id: "mayo", name: "Mayo", price: 50 }, { id: "aioli", name: "Aioli", price: 80, prices: { [AREA]: 120, [VENUE]: 100 } }] };
const burger = [patty, point, extras, without, sauces];

describe("extras on a line", () => {
    it("charges the same extra twice as one option with its count", () => {
        const choice = chooseModifiers(burger, ["beef", "rare", "meat", "meat"]);
        expect(choice).toEqual({ ok: true, modifiers: [{ id: "beef", name: "Beef", price: 0 }, { id: "rare", name: "Rare", price: 0 }, { id: "meat", name: "Extra meat", price: 200, count: 2, station: "grill" }] });
        // A 5 burger with double meat is 7, twice is 14.
        expect(lineTotal({ unitPrice: 500, quantity: 2, taxRateBp: 1000, modifiers: choice.ok ? choice.modifiers : [] })).toBe(1400);
    });

    it("refuses the same option twice where the group does not repeat", () => {
        expect(chooseModifiers(burger, ["beef", "rare", "bbq", "bbq"])).toMatchObject({ ok: false, groupId: "sauces" });
    });

    it("counts repeats against the group's most", () => {
        expect(chooseModifiers(burger, ["beef", "rare", "meat", "meat", "meat", "egg", "egg"]).ok).toBe(false);
        expect(stepModifier(burger, ["beef", "rare", "meat", "meat", "meat", "egg"], "meat", 1)).toEqual(["beef", "rare", "meat", "meat", "meat", "egg"]);
        expect(stepModifier(burger, ["beef", "meat"], "meat", 1)).toEqual(["beef", "meat", "meat"]);
        expect(countOf(stepModifier(burger, ["beef", "meat", "meat"], "meat", -1), "meat")).toBe(1);
    });

    it("gives the first picks free in the order they were tapped, then charges", () => {
        const choice = chooseModifiers(burger, ["beef", "rare", "aioli", "bbq", "mayo"]);
        expect(choice.ok && choice.modifiers.filter((m) => ["aioli", "bbq", "mayo"].includes(m.id!)).map((m) => m.price)).toEqual([0, 0, 50]);
    });

    it("prices a removal at nothing whatever was typed, and marks it", () => {
        const choice = chooseModifiers(burger, ["beef", "rare", "onion"]);
        expect(choice.ok && choice.modifiers.at(-1)).toEqual({ id: "onion", name: "onion", price: 0, remove: true });
    });

    it("opens a group only after its option, asks for it then, and refuses it otherwise", () => {
        expect(openGroups(burger, ["veggie"]).map((g) => g.id)).not.toContain("point");
        expect(chooseModifiers(burger, ["veggie"]).ok).toBe(true);
        expect(chooseModifiers(burger, ["beef"])).toMatchObject({ ok: false, groupId: "point" });
        expect(chooseModifiers(burger, ["veggie", "rare"])).toMatchObject({ ok: false, groupId: "point" });
        // Swapping the patty takes the cooking point with it.
        expect(toggleModifier(burger, ["beef", "rare"], "veggie")).toEqual(["veggie"]);
    });

    it("never opens a loop of groups", () => {
        const a: ModifierChoiceGroup = { id: "a", min: 0, max: 1, when: "y", options: [{ id: "x", name: "X", price: 0 }] };
        const b: ModifierChoiceGroup = { id: "b", min: 0, max: 1, when: "x", options: [{ id: "y", name: "Y", price: 0 }] };
        expect(openGroups([a, b], ["x", "y"])).toEqual([]);
    });

    it("refuses an option sold out at the venue by name, and never adds it on a tap", () => {
        const context = { soldOut: new Set(["egg"]) };
        expect(chooseModifiers(burger, ["beef", "rare", "egg"], context)).toEqual({ ok: false, groupId: "extras", soldOut: "Egg" });
        expect(toggleModifier(burger, ["beef"], "egg", context)).toEqual(["beef"]);
    });

    it("prices an option by the area first, then the venue, then its own", () => {
        const price = (keys: string[]) => {
            const choice = chooseModifiers([sauces], ["bbq", "mayo", "aioli"], { priceKeys: keys });
            return choice.ok ? choice.modifiers.find((m) => m.id === "aioli")!.price : null;
        };
        expect(price([AREA, VENUE])).toBe(120);
        expect(price(["area-other", VENUE])).toBe(100);
        expect(price(["area-other", "venue-other"])).toBe(80);
    });

    it("adds the allergens of the options chosen", () => {
        expect(optionAllergens(burger, ["beef", "egg"])).toEqual(["eggs"]);
    });

    it("prices groups saved before any of this exactly as before", () => {
        const old = [{ id: "size", min: 1, max: 1, options: [{ id: "s", name: "Caña", price: 0 }, { id: "d", name: "Doble", price: 80 }] }];
        expect(chooseModifiers(old, ["d"])).toEqual({ ok: true, modifiers: [{ id: "d", name: "Doble", price: 80 }] });
        expect(chooseModifiers(old, ["d", "d"]).ok).toBe(false);
        expect(modifierGroupSchema.safeParse({ ...old[0], name: "Size" }).success).toBe(true);
    });
});

describe("shared groups", () => {
    it("adds the shared groups after the product's own, each once, skipping one that is gone", () => {
        const library = [{ id: "set-1", groups: [sauces, extras] }];
        expect(withShared([patty, sauces], ["set-1", "gone"], library).map((g) => g.id)).toEqual(["patty", "sauces", "extras"]);
    });
});

describe("how a station reads the options", () => {
    const words = (name: string) => `SIN ${name}`;

    it("prints the count and the removal, and leaves out what another station makes", () => {
        const stored = [{ id: "meat", name: "Extra meat", price: 200, count: 2, station: "grill" }, { id: "egg", name: "Egg", price: 100 }, { id: "onion", name: "onion", price: 0, remove: true }, { id: "bbq", name: "BBQ", price: 0, count: 3 }];
        expect(stationLabels(stored, words)).toEqual(["Egg", "SIN onion", "3x BBQ"]);
        expect(modifierLabel({ name: "Egg" }, words)).toBe("Egg");
        expect(stationLabels("not json", words)).toEqual([]);
    });

    it("finds a stored line's options again, by id or by the name of an older line", () => {
        expect(idsOfChosen(burger, [{ id: "meat", name: "Extra meat", count: 2 }, { name: "Egg" }])).toEqual(["meat", "meat", "egg"]);
    });
});

describe("the editor's drafts", () => {
    const typed = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");

    it("keeps every new field through a save and back", () => {
        const groups = toGroups(toDrafts([patty, point, extras, without, sauces].map((g) => ({ ...g, name: g.name ?? g.id })) as never, typed));
        expect(groups.find((g) => g.id === "point")?.when).toBe("beef");
        expect(groups.find((g) => g.id === "extras")).toMatchObject({ repeat: true, max: 4 });
        expect(groups.find((g) => g.id === "sauces")).toMatchObject({ free: 2 });
        expect(groups.find((g) => g.id === "sauces")?.options[2]).toMatchObject({ prices: { [AREA]: 120, [VENUE]: 100 } });
        expect(groups.find((g) => g.id === "without")?.options[0]).toEqual({ id: "onion", name: "onion", price: 0, remove: true });
        expect(groups.find((g) => g.id === "extras")?.options[0]).toMatchObject({ station: "grill" });
        for (const group of groups) expect(modifierGroupSchema.safeParse(group).success).toBe(true);
    });

    it("lets a repeating group take more than it has options", () => {
        const [group] = toGroups([{ id: "g", name: "Meat", required: false, max: 3, repeat: true, options: [{ id: "m", name: "Extra meat", price: "1" }] }]);
        expect(group!.max).toBe(3);
    });

    it("flags an option's place price that cannot be read", () => {
        const check = checkDrafts([{ id: "g", name: "Sauces", required: false, max: 1, options: [{ id: "a", name: "Aioli", price: "0,80", prices: { v: "abc" } }] }]);
        expect(check.ok).toBe(false);
        expect(check.groups[0]!.options[0]).toBe("placePrice");
    });

    it("drops an opener that is not another group's option", () => {
        const [group] = toGroups([{ id: "g", name: "Cooking", required: true, max: 1, when: "g-own", options: [{ id: "g-own", name: "Rare", price: "" }] }]);
        expect(group!.when).toBeUndefined();
    });
});

describe("an option's price where the check moves", () => {
    it("charges the same units at the new place's price, keeps the free ones free, and leaves what it cannot find", () => {
        const choice = chooseModifiers(burger, ["beef", "rare", "aioli", "bbq", "mayo", "onion"], { priceKeys: [VENUE] });
        expect(choice.ok && choice.modifiers.find((m) => m.id === "aioli")).toEqual({ id: "aioli", name: "Aioli", price: 0, paid: 0 });
        const moved = repriceChosen(choice.ok ? choice.modifiers : [], burger, [AREA, VENUE]);
        expect(moved.map((m) => [m.id, m.price])).toEqual([["beef", 0], ["rare", 0], ["aioli", 0], ["bbq", 0], ["mayo", 50], ["onion", 0]]);
        const twice = repriceChosen([{ id: "aioli", name: "Aioli", price: 200, count: 2 }, { name: "Old line", price: 30 }, { id: "gone", name: "Gone", price: 40 }], burger, [AREA]);
        expect(twice.map((m) => m.price)).toEqual([240, 30, 40]);
    });
});
