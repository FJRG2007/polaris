/**
 * The product photos the hospitality app ships (BUG-0120): every one is a
 * file in the app's own bundle, small, square WebP, named in both languages,
 * and credited - who took it, on what license, where it was published. A photo
 * without a license that allows redistribution must never ship.
 */

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import {
    foldSearch,
    LIBRARY,
    LIBRARY_BASE,
    LIBRARY_CATEGORIES,
    libraryAddress,
    searchLibrary
} from "@polaris-app/hospitality/src/model/image-library";
import { readAppPackage } from "../../../../../scripts/app-package.mjs";

const APP = join(__dirname, "..", "..", "..", "..", "hospitality");
const FOLDER = join(APP, "assets", "library");
const REDISTRIBUTABLE = /^(CC0|Public domain|CC BY [1-4]\.0|CC BY-SA [1-4]\.0)$/;

interface Credit {
    file: string;
    title: string;
    author: string;
    license: string;
    licenseUrl: string;
    source: string;
}
const manifest = JSON.parse(readFileSync(join(FOLDER, "manifest.json"), "utf8")) as {
    images: Record<string, Credit>;
};
const messages = (locale: string) =>
    JSON.parse(readFileSync(join(APP, "messages", locale, "hospitality.json"), "utf8")) as {
        library: { items: Record<string, string>; categories: Record<string, string> };
    };

describe("the bundled product photos", () => {
    it("ships the folder in the app's bundle and serves it from there, never another host", () => {
        const pkg = readAppPackage(join(APP, "package.json")) as {
            polaris: { assets: Record<string, string> };
        };
        expect(pkg.polaris.assets.library).toBe("assets/library");
        expect(LIBRARY_BASE).toBe("/api/app-bundles/hospitality/current/assets/library/");
        for (const image of LIBRARY)
            expect(libraryAddress(image)).toMatch(
                /^\/api\/app-bundles\/hospitality\/current\/assets\/library\/[a-z-]+\.webp$/
            );
    });

    it("has a small square WebP file for every item, and no file nobody names", () => {
        for (const image of LIBRARY) {
            const path = join(FOLDER, `${image.id}.webp`);
            expect(existsSync(path), image.id).toBe(true);
            const bytes = readFileSync(path);
            expect(bytes.subarray(0, 4).toString("ascii")).toBe("RIFF");
            expect(bytes.subarray(8, 12).toString("ascii")).toBe("WEBP");
            expect(statSync(path).size, image.id).toBeLessThan(60 * 1024);
        }
        const files = readdirSync(FOLDER).filter((name) => name.endsWith(".webp"));
        expect(files.sort()).toEqual(LIBRARY.map((image) => `${image.id}.webp`).sort());
    });

    it("credits every photo with a redistributable license, its author and its source", () => {
        expect(Object.keys(manifest.images).sort()).toEqual(
            LIBRARY.map((image) => image.id).sort()
        );
        for (const [id, credit] of Object.entries(manifest.images)) {
            expect(credit.file, id).toBe(`${id}.webp`);
            expect(credit.license, id).toMatch(REDISTRIBUTABLE);
            expect(credit.author.trim(), id).not.toBe("");
            expect(credit.source, id).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
            if (credit.license.startsWith("CC BY"))
                expect(credit.licenseUrl, id).toMatch(/^https?:\/\/creativecommons\.org\//);
        }
    });

    it("names every item and category in English and Spanish", () => {
        for (const locale of ["en-US", "es-ES"]) {
            const words = messages(locale).library;
            for (const image of LIBRARY)
                expect(words.items[image.id], `${locale} ${image.id}`).toBeTruthy();
            for (const category of LIBRARY_CATEGORIES)
                expect(words.categories[category], `${locale} ${category}`).toBeTruthy();
        }
    });
});

describe("searching the library", () => {
    const words = messages("es-ES").library;
    const search = (query: string) =>
        searchLibrary(
            query,
            (image) => words.items[image.id]!,
            (category) => words.categories[category]!
        ).map((image) => image.id);

    it("folds accents and case, so either spelling finds the item", () => {
        expect(foldSearch("  Café   con LECHE ")).toBe("cafe con leche");
        expect(search("cafe con leche")).toContain("cafe-con-leche");
        expect(search("JAMON")).toEqual(["jamon"]);
    });

    it("finds by the other language, a keyword or the category, and every word must match", () => {
        expect(search("beer")).toEqual(["cana"]);
        expect(search("postres")).toEqual(["flan"]);
        expect(search("tortilla patatas")).toEqual(["tortilla"]);
        expect(search("tortilla paella")).toEqual([]);
    });

    it("shows everything for an empty search", () => {
        expect(search("   ")).toHaveLength(LIBRARY.length);
    });
});
