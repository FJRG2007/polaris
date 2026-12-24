/**
 * The Emoji & Symbols catalog and its grid: found by name in every locale,
 * toned the way Unicode spells a toned emoji, sectioned with the recently used
 * first, and walked with the arrow keys eight tiles to a row.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { gridRows, gridSections, rowOf, stepGrid } from "@/lib/emoji/grid";
import { NO_PREFERENCES, toggledFavorite, withRecent } from "@/lib/emoji/preferences";
import { codePoints, entryName, loadCatalog, searchCatalog, withTone, type CatalogEntry } from "@/lib/emoji/catalog";

let catalog: readonly CatalogEntry[] = [];

beforeAll(async () => {
    catalog = await loadCatalog();
});

const find = (char: string) => catalog.find((entry) => entry.char === char)!;

describe("the catalog", () => {
    it("has every emoji group and every symbol category", () => {
        const categories = new Set(catalog.map((entry) => entry.category));
        for (const key of ["smileys", "people", "nature", "food", "travel", "activities", "objects", "symbols", "flags", "arrows", "math", "currency", "punctuation", "shapes"]) {
            expect(categories.has(key as CatalogEntry["category"]), key).toBe(true);
        }
        expect(catalog.length).toBeGreaterThan(2000);
        // A toned form is drawn from its base, never listed as a tile of its own.
        expect(catalog.some((entry) => /[\u{1F3FB}-\u{1F3FF}]/u.test(entry.char))).toBe(false);
    });

    it("finds by the English name, as Raycast's 'point' does", () => {
        const found = searchCatalog(catalog, "point", null).map((entry) => entry.char);
        expect(found).toContain("\u{1FAF5}");
        expect(found).toContain("\u{1F449}");
    });

    it("finds by the Spanish name and keywords whatever the reader's language", () => {
        expect(searchCatalog(catalog, "corazón rojo", null).map((entry) => entry.char)).toContain("❤️");
        expect(searchCatalog(catalog, "flecha izquierda", "arrows").map((entry) => entry.char)).toContain("←");
    });

    it("finds by chat's own words, so both pickers answer the same", () => {
        expect(searchCatalog(catalog, "rofl", null).map((entry) => entry.char)).toContain("\u{1F923}");
    });

    it("finds a pasted emoji as itself, with or without its variation selector", () => {
        expect(searchCatalog(catalog, "❤", null).map((entry) => entry.char)).toEqual(["❤️"]);
    });

    it("keeps to the category picked", () => {
        const found = searchCatalog(catalog, "", "currency");
        expect(found.length).toBeGreaterThan(20);
        expect(found.every((entry) => entry.category === "currency")).toBe(true);
        expect(found.map((entry) => entry.char)).toContain("€");
    });

    it("names an entry in the reader's language, English titled and falling back when CLDR has none", () => {
        const viewer = find("\u{1FAF5}");
        expect(entryName(viewer, "en-US")).toBe("Index Pointing At The Viewer");
        expect(entryName(viewer, "es-ES")).toMatch(/^[A-ZÁÉÍÓÚ]/);
        expect(entryName({ names: { "en-US": "non-breaking hyphen" } }, "es-ES")).toBe("Non-Breaking Hyphen");
    });

    it("puts the skin tone after the first code point, dropping its variation selector", () => {
        expect(withTone(find("\u{1F44D}"), 3)).toBe("\u{1F44D}\u{1F3FD}");
        expect(withTone(find("☝️"), 1)).toBe("☝\u{1F3FB}");
        expect(withTone(find("\u{1F600}"), 3)).toBe("\u{1F600}");
        expect(withTone(find("\u{1F44D}"), 0)).toBe("\u{1F44D}");
    });

    it("writes code points as Unicode does", () => {
        expect(codePoints("\u{1F44D}")).toBe("U+1F44D");
        expect(codePoints("❤️")).toBe("U+2764 U+FE0F");
    });
});

describe("the grid", () => {
    it("browses favorites, then recently used, then every category", () => {
        const preferences = withRecent(withRecent(toggledFavorite(NO_PREFERENCES, "⭐"), "\u{1F44D}"), "\u{1F600}");
        const sections = gridSections(catalog, "", null, preferences);
        expect(sections.slice(0, 3).map((section) => section.key)).toEqual(["favorites", "recent", "smileys"]);
        expect(sections[1]!.entries.map((entry) => entry.char)).toEqual(["\u{1F600}", "\u{1F44D}"]);
        expect(sections.at(-1)!.key).toBe("shapes");
    });

    it("leads a search with the matches used most recently", () => {
        const preferences = withRecent(NO_PREFERENCES, "\u{1F447}");
        const [results] = gridSections(catalog, "point", null, preferences);
        expect(results!.key).toBe("results");
        expect(results!.entries[0]!.char).toBe("\u{1F447}");
        expect(gridSections(catalog, "zzzzqqq", null, NO_PREFERENCES)).toEqual([]);
    });

    it("moves eight tiles a row, across headings, keeping the column", () => {
        const sections = [
            { key: "recent" as const, entries: catalog.slice(0, 3) },
            { key: "smileys" as const, entries: catalog.slice(0, 20) }
        ];
        const rows = gridRows(sections);
        expect(rows.map((row) => row.kind)).toEqual(["heading", "tiles", "heading", "tiles", "tiles", "tiles"]);
        // From the third recent tile, down lands in the first smileys row, same column.
        expect(stepGrid("ArrowDown", 2, rows)).toBe(5);
        expect(stepGrid("ArrowDown", 5, rows)).toBe(13);
        expect(stepGrid("ArrowUp", 13, rows)).toBe(5);
        // A short row keeps the last tile it has.
        expect(stepGrid("ArrowDown", 18, rows)).toBe(22);
        expect(stepGrid("ArrowUp", 7, rows)).toBe(2);
        expect(stepGrid("ArrowRight", 22, rows)).toBe(22);
        expect(stepGrid("ArrowLeft", 0, rows)).toBe(0);
        expect(stepGrid("End", 0, rows)).toBe(22);
        expect(stepGrid("PageDown", 0, rows)).toBe(19);
        expect(stepGrid("a", 0, rows)).toBeNull();
        expect(rowOf(rows, 13)).toBe(4);
    });
});
