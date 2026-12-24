/**
 * Sold-out extras from the kitchen (owner, 2026-12-07): every option on the
 * menu once - products' own groups and shared ones - with what the venue has
 * out, the optimistic flip the screens apply, and the till leaving an option
 * that is out off the choices it offers (model/modifiers), so marking one at
 * the kitchen is reflected on the ordering side.
 */

import { describe, expect, it } from "vitest";
import { chooseModifiers } from "@polaris-app/hospitality/src/model/modifiers";
import { flipOption, menuOptions, searchOptions, soldOutOptions } from "@polaris-app/hospitality/src/model/sold-out-options";

const group = (id: string, name: string, options: Array<[string, string]>) => ({ id, name, min: 0, max: 3, options: options.map(([oid, oname]) => ({ id: oid, name: oname, price: 50 })) });

const menu = {
    products: [
        { modifiers: [group("g1", "Extras", [["bacon", "Bacon"], ["cheese", "Cheese"]])] },
        { modifiers: [group("g2", "Bread", [["gf", "Gluten-free bread"]])] },
        { modifiers: [] }
    ],
    modifierSets: [{ groups: [group("g3", "Sauces", [["aioli", "Alioli"], ["bacon", "Bacon (again)"]])] }]
};

describe("menuOptions", () => {
    it("lists every option once, by name, named by its group", () => {
        const options = menuOptions(menu);
        expect(options.map((o) => o.id)).toEqual(["aioli", "bacon", "cheese", "gf"]);
        expect(options.find((o) => o.id === "bacon")).toEqual({ id: "bacon", name: "Bacon", group: "Extras" });
        expect(options.find((o) => o.id === "aioli")?.group).toBe("Sauces");
    });

    it("is empty with no menu or no options", () => {
        expect(menuOptions(null)).toEqual([]);
        expect(menuOptions({ products: [{ modifiers: [] }] })).toEqual([]);
    });
});

describe("soldOutOptions", () => {
    it("is the options the venue has out, ignoring ids gone from the menu", () => {
        const out = soldOutOptions(menuOptions(menu), ["gf", "gone-option", "bacon"]);
        expect(out.map((o) => o.id)).toEqual(["bacon", "gf"]);
        expect(soldOutOptions(menuOptions(menu), undefined)).toEqual([]);
    });
});

describe("flipOption", () => {
    it("marks out and back, and the same answer twice changes nothing", () => {
        expect(flipOption([], "bacon", true)).toEqual(["bacon"]);
        expect(flipOption(["bacon"], "bacon", true)).toEqual(["bacon"]);
        expect(flipOption(["bacon", "gf"], "bacon", false)).toEqual(["gf"]);
        expect(flipOption(undefined, "gf", false)).toEqual([]);
    });

    it("rolls back to exactly what it was", () => {
        const before = ["gf"];
        expect(flipOption(flipOption(before, "bacon", true), "bacon", false)).toEqual(before);
    });
});

describe("searchOptions", () => {
    it("finds by option or group name, accents and case folded", () => {
        const options = menuOptions(menu);
        expect(searchOptions(options, "ALIOLI").map((o) => o.id)).toEqual(["aioli"]);
        expect(searchOptions(options, "sauces").map((o) => o.id)).toEqual(["aioli"]);
        expect(searchOptions(options, "  ").length).toBe(options.length);
        expect(searchOptions([{ id: "x", name: "Jamón", group: "Extras" }], "jamon").map((o) => o.id)).toEqual(["x"]);
    });
});

describe("on the ordering side", () => {
    const groups = [group("g1", "Extras", [["bacon", "Bacon"], ["cheese", "Cheese"]])];

    it("refuses a sold-out option by name and takes the rest", () => {
        const soldOut = new Set(flipOption([], "bacon", true));
        const refused = chooseModifiers(groups, ["bacon"], { soldOut });
        expect(refused).toMatchObject({ ok: false, soldOut: "Bacon" });
        expect(chooseModifiers(groups, ["cheese"], { soldOut })).toMatchObject({ ok: true });
    });

    it("takes it again once it is back in stock", () => {
        const soldOut = new Set(flipOption(["bacon"], "bacon", false));
        expect(chooseModifiers(groups, ["bacon"], { soldOut })).toMatchObject({ ok: true });
    });
});
