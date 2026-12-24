/**
 * The menu-wide duplicate scan (owner, 2026-12-07: "no false positives"): only
 * items that are the same beyond doubt are grouped, and nothing merges by
 * itself.
 */

import { describe, expect, it } from "vitest";
import { duplicateGroups, groupKey } from "@polaris-app/hospitality/src/model/duplicates";

const item = (id: string, over: Partial<{ categoryId: string; name: string; sku: string | null; price: number; areaId: string | null }> = {}) => ({
    id,
    categoryId: "drinks",
    name: "Caña",
    sku: null,
    price: 250,
    areaId: null,
    ...over
});

describe("duplicateGroups", () => {
    it("groups the same code, whatever the names", () => {
        const groups = duplicateGroups([item("a", { sku: "84 1234", name: "Coca-Cola" }), item("b", { sku: "841234", name: "Coke 33cl" })]);
        expect(groups).toHaveLength(1);
        expect(groups[0]!.reason).toBe("code");
        expect(groups[0]!.products.map((p) => p.id)).toEqual(["a", "b"]);
    });

    it("groups the same name, category and price once case, accents and punctuation are set aside", () => {
        const groups = duplicateGroups([item("a", { name: "Caña" }), item("b", { name: "  cana. " })]);
        expect(groups).toEqual([{ reason: "same", products: [expect.objectContaining({ id: "a" }), expect.objectContaining({ id: "b" })] }]);
    });

    it("never groups a near name, another price, another category or another area", () => {
        expect(duplicateGroups([item("a", { name: "Caña" }), item("b", { name: "Cañas" })])).toEqual([]);
        expect(duplicateGroups([item("a"), item("b", { price: 300 })])).toEqual([]);
        expect(duplicateGroups([item("a"), item("b", { categoryId: "beer" })])).toEqual([]);
        expect(duplicateGroups([item("a", { areaId: "terrace" }), item("b", { areaId: "bar" })])).toEqual([]);
        expect(duplicateGroups([item("a", { areaId: "terrace" }), item("b")])).toEqual([]);
    });

    it("puts an item in one group only: the code wins", () => {
        const groups = duplicateGroups([item("a", { sku: "1" }), item("b", { sku: "1" }), item("c")]);
        expect(groups.map((g) => g.reason)).toEqual(["code"]);
    });

    it("keys a group the same whatever order its items come in", () => {
        expect(groupKey({ products: [{ id: "b" }, { id: "a" }] })).toBe(groupKey({ products: [{ id: "a" }, { id: "b" }] }));
    });
});
