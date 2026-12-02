import { describe, expect, it } from "vitest";
import { exactCodeMatch, matchParts, searchProducts, searchWords } from "@polaris-app/hospitality/src/model/product-search";

const CATEGORIES: Record<string, string> = { drinks: "Bebidas", tapas: "Tapas" };
const name = (id: string) => CATEGORIES[id] ?? "";
const MENU = [
    { id: "1", name: "Caña", sku: "8410000000017", categoryId: "drinks" },
    { id: "2", name: "Tinto de verano", sku: null, categoryId: "drinks" },
    { id: "3", name: "Patatas bravas", sku: "TAP-01", categoryId: "tapas" },
    { id: "4", name: "Croquetas de jamón", sku: null, categoryId: "tapas" },
    { id: "5", name: "Vino tinto Rioja", sku: null, categoryId: "drinks" }
];
const ids = (query: string) => searchProducts(MENU, query, name).map((p) => p.id);

describe("searchProducts", () => {
    it("returns the menu untouched for an empty or blank query", () => {
        expect(ids("")).toEqual(["1", "2", "3", "4", "5"]);
        expect(ids("   ")).toEqual(["1", "2", "3", "4", "5"]);
    });

    it("ignores accents and case both ways", () => {
        expect(ids("cana")).toEqual(["1"]);
        expect(ids("CAÑA")).toEqual(["1"]);
        expect(ids("jamon")).toEqual(["4"]);
    });

    it("finds a product by its code or barcode", () => {
        expect(ids("8410000000017")).toEqual(["1"]);
        expect(ids("tap-01")).toEqual(["3"]);
    });

    it("finds products by their category name", () => {
        expect(ids("tapas")).toEqual(["3", "4"]);
    });

    it("needs every word, in any order", () => {
        expect(ids("rioja tinto")).toEqual(["5"]);
        expect(ids("tinto bravas")).toEqual([]);
    });

    it("puts names that start with the query first, then the menu order", () => {
        expect(ids("tinto")).toEqual(["2", "5"]);
        expect(ids("bebidas")).toEqual(["1", "2", "5"]);
    });

    it("finds nothing for a word that is nowhere", () => {
        expect(ids("zebra")).toEqual([]);
    });
});

describe("matchParts", () => {
    it("marks the matching characters, keeping the original accents", () => {
        expect(matchParts("Croquetas de jamón", "jamon")).toEqual([
            { text: "Croquetas de ", match: false },
            { text: "jamón", match: true }
        ]);
    });

    it("marks every word and every occurrence", () => {
        expect(matchParts("Tinto tinto", "TIN")).toEqual([
            { text: "Tin", match: true },
            { text: "to ", match: false },
            { text: "tin", match: true },
            { text: "to", match: false }
        ]);
    });

    it("returns the text whole when nothing is searched", () => {
        expect(matchParts("Caña", "")).toEqual([{ text: "Caña", match: false }]);
        expect(searchWords("  Caña   Grande ")).toEqual(["cana", "grande"]);
    });
});

describe("exactCodeMatch", () => {
    it("finds the one product whose code is exactly what was scanned", () => {
        expect(exactCodeMatch(MENU, "8410000000017")?.id).toBe("1");
        expect(exactCodeMatch(MENU, " tap-01 ")?.id).toBe("3");
        expect(exactCodeMatch(MENU, "TAP 01")).toBeNull();
    });

    it("takes nothing for a partial code, a name or an empty field", () => {
        expect(exactCodeMatch(MENU, "8410")).toBeNull();
        expect(exactCodeMatch(MENU, "caña")).toBeNull();
        expect(exactCodeMatch(MENU, "   ")).toBeNull();
    });

    it("guesses nothing when two products share the code", () => {
        const twice = [...MENU, { id: "6", name: "Caña doble", sku: "8410000000017", categoryId: "drinks" }];
        expect(exactCodeMatch(twice, "8410000000017")).toBeNull();
    });
});
