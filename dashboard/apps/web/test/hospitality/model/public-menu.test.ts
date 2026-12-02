/**
 * The guest menu by QR: what a guest sitting down is shown, right now, at this
 * venue's prices - an area's own dish, a takeaway-only one and one outside its
 * hours are left out, a sold-out one stays marked, empty categories go - and
 * each dish in the guest's language, falling back to what was typed.
 */

import { describe, expect, it } from "vitest";
import { projectMenu, storedPictureKey, withoutAllergens, type MenuSource } from "@polaris-app/hospitality/src/model/public-menu";
import {
    baseLanguageFor,
    localized,
    mergeTranslations,
    pickLanguage,
    readTranslations,
    translationColumn,
    translationsSchema
} from "@polaris-app/hospitality/src/model/menu-translations";

/** Friday 2026-11-27 at 21:00 in Madrid. */
const FRIDAY_NIGHT = new Date("2026-11-27T20:00:00Z");

function product(over: Partial<MenuSource["products"][number]> & { id: string }): MenuSource["products"][number] {
    return {
        categoryId: "c1",
        areaId: null,
        name: over.id,
        description: "",
        price: 1000,
        imageUrl: null,
        allergens: [],
        available: true,
        schedule: null,
        translations: null,
        ...over
    };
}

function source(over: Partial<MenuSource> = {}): MenuSource {
    return {
        venue: { name: "Bar Sol", currency: "EUR", country: "ES", timeZone: "" },
        categories: [
            { id: "c1", name: "Tapas", color: "amber", imageUrl: "/api/hospitality/images?i=local%3A00000000-0000-0000-0000-000000000001", translations: { en: { name: "Small plates" } } },
            { id: "c2", name: "Postres", color: "pink", imageUrl: null }
        ],
        products: [],
        overrides: [],
        picture: (url) => (storedPictureKey(url) ? `/guest/${storedPictureKey(url)}` : null),
        ...over
    };
}

describe("the guest menu", () => {
    it("shows this venue's price where it overrides the menu's, and the menu's elsewhere", () => {
        const menu = projectMenu(
            source({
                products: [product({ id: "bravas", price: 550 }), product({ id: "croquetas", price: 700 })],
                overrides: [{ productId: "bravas", price: 600, available: true }]
            }),
            FRIDAY_NIGHT
        );
        expect(menu.products.map((p) => [p.id, p.price])).toEqual([["bravas", 600], ["croquetas", 700]]);
    });

    it("keeps a dish sold out for the whole menu or for this venue, marked", () => {
        const menu = projectMenu(
            source({
                products: [product({ id: "bravas", available: false }), product({ id: "croquetas" }), product({ id: "pulpo" })],
                overrides: [{ productId: "croquetas", price: null, available: false }]
            }),
            FRIDAY_NIGHT
        );
        expect(menu.products.map((p) => [p.id, p.soldOut])).toEqual([["bravas", true], ["croquetas", true], ["pulpo", false]]);
    });

    it("leaves out an area's own dish, a takeaway-only one and one outside its hours", () => {
        const menu = projectMenu(
            source({
                products: [
                    product({ id: "terrace-only", areaId: "a1" }),
                    product({ id: "to-go", schedule: { days: [], from: null, to: null, channels: ["takeaway"] } }),
                    product({ id: "breakfast", schedule: { days: [], from: 8 * 60, to: 12 * 60, channels: [] } }),
                    product({ id: "dinner", schedule: { days: [5], from: 20 * 60, to: 23 * 60, channels: ["dineIn"] } })
                ]
            }),
            FRIDAY_NIGHT
        );
        expect(menu.products.map((p) => p.id)).toEqual(["dinner"]);
    });

    it("drops a category with nothing to show and keeps the order it was given", () => {
        const menu = projectMenu(source({ products: [product({ id: "flan", categoryId: "c2" })] }), FRIDAY_NIGHT);
        expect(menu.categories.map((c) => c.id)).toEqual(["c2"]);
    });

    it("serves stored pictures through the guest route and drops what a guest could not open", () => {
        const menu = projectMenu(
            source({ products: [product({ id: "bravas", imageUrl: "/api/hospitality/images?i=local:00000000-0000-0000-0000-000000000002" }), product({ id: "pan", imageUrl: "/somewhere/else.png" })] }),
            FRIDAY_NIGHT
        );
        expect(menu.categories[0]?.imageUrl).toBe("/guest/local:00000000-0000-0000-0000-000000000001");
        expect(menu.products.map((p) => p.imageUrl)).toEqual(["/guest/local:00000000-0000-0000-0000-000000000002", null]);
    });

    it("sends nothing a guest should not see: no cost, tax, station, code or other venue", () => {
        const menu = projectMenu(source({ products: [product({ id: "bravas", allergens: ["eggs", "nonsense", "gluten"] })] }), FRIDAY_NIGHT);
        expect(Object.keys(menu.products[0]!).sort()).toEqual(["allergens", "categoryId", "description", "id", "imageUrl", "name", "price", "soldOut", "translations"]);
        expect(menu.products[0]?.allergens).toEqual(["gluten", "eggs"]);
        expect(Object.keys(menu.venue).sort()).toEqual(["baseLanguage", "currency", "languages", "name"]);
    });

    it("offers the language it was typed in first, then every translation", () => {
        const menu = projectMenu(
            source({ products: [product({ id: "bravas", translations: { fr: { name: "Pommes de terre" }, en: { name: "Spicy potatoes" } } })] }),
            FRIDAY_NIGHT
        );
        expect(menu.venue.baseLanguage).toBe("es");
        expect(menu.venue.languages).toEqual(["es", "en", "fr"]);
        const abroad = projectMenu(source({ venue: { name: "Bar", currency: "EUR", country: "", timeZone: "" }, products: [product({ id: "x" })] }), FRIDAY_NIGHT);
        expect(abroad.venue.baseLanguage).toBeNull();
        expect(abroad.venue.languages).toEqual(["en"]);
    });

    it("hides every dish that declares an allergen the guest avoids", () => {
        const dishes = [{ id: "a", allergens: ["gluten", "milk"] }, { id: "b", allergens: [] }, { id: "c", allergens: ["fish"] }];
        expect(withoutAllergens(dishes, ["gluten"]).map((d) => d.id)).toEqual(["b", "c"]);
        expect(withoutAllergens(dishes, new Set(["fish", "milk"])).map((d) => d.id)).toEqual(["b"]);
        expect(withoutAllergens(dishes, [])).toHaveLength(3);
    });
});

describe("menu translations", () => {
    it("falls back field by field to what was typed", () => {
        const base = { name: "Pulpo a la gallega", description: "Con pimentón" };
        expect(localized(base, { fr: { name: "Poulpe", description: "" } }, "fr")).toEqual({ name: "Poulpe", description: "Con pimentón" });
        expect(localized(base, { fr: { name: "Poulpe", description: "" } }, "de")).toEqual(base);
        expect(localized(base, {}, null)).toEqual(base);
    });

    it("picks the first of the guest's languages the menu is in", () => {
        expect(pickLanguage(["de-DE", "fr-CH", "en"], ["es", "en", "fr"])).toBe("fr");
        expect(pickLanguage(["ja", "zh"], ["es", "en"])).toBeNull();
        expect(pickLanguage([], ["es"])).toBeNull();
    });

    it("guesses the typed language from the venue's country", () => {
        expect(baseLanguageFor("ES-CN")).toBe("es");
        expect(baseLanguageFor("PT")).toBe("pt");
        expect(baseLanguageFor("")).toBeNull();
    });

    it("stores only languages with something typed, within their limits", () => {
        expect(translationsSchema.parse({ fr: { name: " Poulpe ", description: "" }, de: { name: "", description: "" } })).toEqual({ fr: { name: "Poulpe", description: "" } });
        expect(translationsSchema.safeParse({ ja: { name: "タコ" } }).success).toBe(false);
        expect(translationsSchema.safeParse({ fr: { name: "x".repeat(121) } }).success).toBe(false);
        expect(readTranslations("nonsense")).toEqual({});
        expect(readTranslations(null)).toEqual({});
    });

    it("keeps what a spreadsheet leaves empty", () => {
        const own = { fr: { name: "Poulpe", description: "Au paprika" }, de: { name: "Krake", description: "" } };
        expect(mergeTranslations(own, { fr: { name: "Pieuvre", description: "" } })).toEqual({ fr: { name: "Pieuvre", description: "Au paprika" }, de: { name: "Krake", description: "" } });
    });

    it("recognizes the spreadsheet columns of each language", () => {
        expect(translationColumn("name_fr")).toEqual({ language: "fr", field: "name" });
        expect(translationColumn("descripcion de")).toEqual({ language: "de", field: "description" });
        expect(translationColumn("Name (IT)")).toEqual({ language: "it", field: "name" });
        expect(translationColumn("name")).toBeNull();
        expect(translationColumn("name_ja")).toBeNull();
        expect(translationColumn("namefr")).toBeNull();
    });
});
