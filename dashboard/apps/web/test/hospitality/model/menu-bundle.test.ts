/**
 * A venue's items as a file another venue imports (owner, 2026-12-07, item
 * 16): the file is checked before anything reads it, every item is compared
 * with the destination's menu by the duplicate rule (item 17), the same item
 * is skipped unless the person says otherwise, a look-alike is added unless
 * they skip it, and a set menu keeps pointing at the right dishes.
 */

import { describe, expect, it } from "vitest";
import * as mb from "@polaris-app/hospitality/src/model/menu-bundle";

const id = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const DRINKS = id(1);
const TAPAS = id(2);
const SAUCES = id(3);
const CANA = id(10);
const COKE = id(11);
const BRAVAS = id(12);
const MENU = id(13);

const product = (key: string, category: string, name: string, price: number, over: Record<string, unknown> = {}) => ({
    key,
    category,
    name,
    price,
    taxRateBp: 1000,
    ...over
});

function bundle(products: ReturnType<typeof product>[], extra: Record<string, unknown> = {}) {
    return mb.menuBundleSchema.parse({
        format: mb.MENU_BUNDLE_FORMAT,
        version: mb.MENU_BUNDLE_VERSION,
        currency: "eur",
        venue: "Bar Sur",
        categories: [
            { key: DRINKS, name: "Bebidas", color: "sky" },
            { key: TAPAS, name: "Tapas" }
        ],
        modifierSets: [{ key: SAUCES, name: "Salsas", groups: [{ id: "g1", name: "Salsa", min: 0, max: 1, options: [{ id: "o1", name: "Alioli", price: 0 }] }] }],
        products,
        ...extra
    });
}

describe("reading a menu file", () => {
    it("reads what it wrote, normalized", () => {
        const b = bundle([product(CANA, DRINKS, "  Caña ", 250)]);
        expect(b.currency).toBe("EUR");
        expect(b.products[0]!.name).toBe("Caña");
        expect(mb.readMenuBundle(JSON.stringify(b))).toEqual(b);
    });

    it("refuses anything else: not JSON, another format, an item in a category the file lacks, a repeated item", () => {
        expect(mb.readMenuBundle("nope")).toBeNull();
        expect(mb.readMenuBundle(JSON.stringify({ format: "other", version: 1 }))).toBeNull();
        const good = bundle([product(CANA, DRINKS, "Caña", 250)]);
        expect(mb.readMenuBundle(JSON.stringify({ ...good, products: [{ ...good.products[0], category: id(99) }] }))).toBeNull();
        expect(mb.readMenuBundle(JSON.stringify({ ...good, products: [good.products[0], good.products[0]] }))).toBeNull();
        expect(mb.readMenuBundle(JSON.stringify({ ...good, products: [{ ...good.products[0], price: -1 }] }))).toBeNull();
    });
});

describe("planning an import", () => {
    const menu = {
        categories: [{ id: "c-drinks", name: "BEBIDAS" }],
        modifierSets: [{ id: "s-sauces", name: "salsas" }],
        products: [
            { id: "p-cana", categoryId: "c-drinks", name: "Caña", sku: null, price: 250 },
            { id: "p-coke", categoryId: "c-drinks", name: "Refresco cola", sku: "841", price: 200 }
        ]
    };

    it("reuses a category and an option group by name and creates the rest", () => {
        const plan = mb.planMenuImport(bundle([product(CANA, DRINKS, "Caña", 250)]), menu);
        expect(plan.categories).toEqual({ reuse: { [DRINKS]: "c-drinks" }, create: [TAPAS] });
        expect(plan.modifierSets).toEqual({ reuse: { [SAUCES]: "s-sauces" }, create: [] });
    });

    it("skips the same item, adds a look-alike and a new one, and offers the file's price only where it differs", () => {
        const plan = mb.planMenuImport(
            bundle([
                product(CANA, DRINKS, "caña", 250),
                product(COKE, DRINKS, "Coca-Cola", 220, { sku: "841" }),
                product(BRAVAS, TAPAS, "Bravas", 450),
                product(MENU, DRINKS, "Caña", 300)
            ]),
            menu
        );
        const byKey = Object.fromEntries(plan.items.map((i) => [i.key, i]));
        expect(byKey[CANA]).toMatchObject({ status: "same", action: "skip", actions: ["skip", "add"], match: { id: "p-cana" } });
        expect(byKey[COKE]).toMatchObject({ status: "same", action: "skip", actions: ["skip", "price", "add"], match: { id: "p-coke", price: 200 } });
        expect(byKey[BRAVAS]).toMatchObject({ status: "new", action: "add", match: null });
        // The same name at another price is often a small and a large: never taken for the same item.
        expect(byKey[MENU]).toMatchObject({ status: "similar", action: "add", actions: ["add", "skip", "price"] });
    });

    it("shows the same name in another category as a look-alike, still added, and a different name as new", () => {
        expect(mb.planMenuImport(bundle([product(BRAVAS, TAPAS, "Caña", 250)]), menu).items[0]).toMatchObject({ status: "similar", action: "add" });
        expect(mb.planMenuImport(bundle([product(BRAVAS, TAPAS, "Croquetas", 250)]), menu).items[0]).toMatchObject({ status: "new", action: "add" });
    });

    it("takes the very same row (another venue of this Polaris) as the same item", () => {
        const plan = mb.planMenuImport(bundle([product(CANA, DRINKS, "Caña grande", 400)]), {
            ...menu,
            products: [{ id: CANA, categoryId: "c-drinks", name: "Caña", sku: null, price: 250 }]
        });
        expect(plan.items[0]).toMatchObject({ status: "same", match: { id: CANA }, actions: ["skip", "price", "add"] });
    });

    it("keeps a choice only where the item allows it, and signs what was previewed", () => {
        const plan = mb.planMenuImport(bundle([product(CANA, DRINKS, "Caña", 250), product(BRAVAS, TAPAS, "Bravas", 450)]), menu);
        const actions = mb.resolveActions(plan, { [CANA]: "add", [BRAVAS]: "price" });
        expect(actions.get(CANA)).toBe("add");
        expect(actions.get(BRAVAS)).toBe("add");
        const moved = mb.planMenuImport(bundle([product(CANA, DRINKS, "Caña", 250), product(BRAVAS, TAPAS, "Bravas", 450)]), { ...menu, products: [] });
        expect(mb.planSignature(moved)).not.toBe(mb.planSignature(plan));
        expect(mb.planSignature(plan)).toBe(mb.planSignature(mb.planMenuImport(bundle([product(CANA, DRINKS, "Caña", 250), product(BRAVAS, TAPAS, "Bravas", 450)]), menu)));
    });
});

describe("pointing at the destination's items", () => {
    it("maps a set menu's dishes, a buffet, a combo offer and option groups, and drops what points at nothing", () => {
        const refs = mb.remapProductRefs(
            {
                setMenu: {
                    courses: [
                        { id: "first", name: "Primero", course: 1, picks: 2, required: true, options: [{ productId: CANA, supplement: 0 }, { productId: COKE, supplement: 50 }] },
                        { id: "drink", name: "Bebida", course: 0, picks: 1, required: true, options: [{ productId: id(98), supplement: 0 }] }
                    ]
                },
                buffet: null,
                upsellId: id(98),
                modifierSets: [SAUCES, id(97)]
            },
            { products: new Map([[CANA, "new-cana"], [COKE, "new-cana"]]), categories: new Map(), modifierSets: new Map([[SAUCES, "s-sauces"]]) }
        );
        // Both dishes became one item here: offered once, and the course asks for one pick.
        expect(refs.setMenu).toEqual({ courses: [expect.objectContaining({ id: "first", picks: 1, options: [{ productId: "new-cana", supplement: 0 }] })] });
        expect(refs.upsellId).toBeNull();
        expect(refs.modifierSets).toEqual(["s-sauces"]);
    });

    it("names the file after the venue and the day", () => {
        expect(mb.bundleFileName("Bar Sur / Triana", new Date("2026-12-07T10:00:00Z"))).toBe("bar-sur-triana-2026-12-07.polaris-menu.json");
        expect(mb.bundleFileName("", new Date("2026-12-07T10:00:00Z"))).toBe("menu-2026-12-07.polaris-menu.json");
    });
});
