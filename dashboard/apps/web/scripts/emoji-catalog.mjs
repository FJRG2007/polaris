#!/usr/bin/env node
/**
 * Writes `src/lib/emoji/catalog-data.ts`, the launcher's Emoji & Symbols
 * catalog, from the Unicode and CLDR sources pinned below.
 *
 *     node scripts/emoji-catalog.mjs
 *
 * Emoji come from `emoji-test.txt` (every fully-qualified emoji, its group and
 * its name), symbols from `UnicodeData.txt` (the arrows, math, currency,
 * punctuation and shape blocks), and the names and keywords in every locale
 * the dashboard ships from CLDR's annotations. Skin tones are not listed one
 * by one: an emoji is marked as taking one when each of the five toned forms
 * is the base with the modifier after its first code point, which is the rule
 * `withTone` applies when it draws one.
 *
 * Run it again to move to a newer Unicode or CLDR, and bump the versions here.
 */

import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";

/** The newest emoji that renders on the fonts Windows 10 and macOS 13 ship. */
const EMOJI_VERSION = "15.1";
const UCD_VERSION = "15.1.0";
const CLDR_VERSION = "44.1.0";
/** Every locale the dashboard has (packages/core/src/i18n/locales.ts), as CLDR names it. */
const LOCALES = { "en-US": "en", "es-ES": "es" };
/** Keywords kept per locale, beyond the name. */
const MAX_KEYWORDS = 8;

const TONES = ["1F3FB", "1F3FC", "1F3FD", "1F3FE", "1F3FF"];

/** The symbol blocks, by category: inclusive code point ranges and single points. */
const SYMBOL_BLOCKS = {
    arrows: [[0x2190, 0x21ff], [0x27f0, 0x27ff], [0x2b00, 0x2b11]],
    math: [[0x2200, 0x22ff], [0xb1], [0xd7], [0xf7], [0xac], [0xb0], [0x221e], [0x2030]],
    currency: [[0x20a0, 0x20c0], [0x24], [0xa2], [0xa3], [0xa4], [0xa5]],
    punctuation: [[0x2010, 0x205e], [0xa1], [0xa7], [0xab], [0xb6], [0xb7], [0xbb], [0xbf], [0xa9], [0xae], [0x2122]],
    shapes: [[0x25a0, 0x25ff], [0x2b12, 0x2b2f]]
};

/** emoji-test's groups, as the catalog names them. */
const EMOJI_GROUPS = {
    "Smileys & Emotion": "smileys",
    "People & Body": "people",
    "Animals & Nature": "nature",
    "Food & Drink": "food",
    "Travel & Places": "travel",
    Activities: "activities",
    Objects: "objects",
    Symbols: "symbols",
    Flags: "flags"
};

async function text(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response.text();
}

const CLDR_BASE = `https://raw.githubusercontent.com/unicode-org/cldr-json/${CLDR_VERSION}/cldr-json`;
const cldr = (kind, locale) =>
    kind === "derived"
        ? `${CLDR_BASE}/cldr-annotations-derived-full/annotationsDerived/${locale}/annotations.json`
        : `${CLDR_BASE}/cldr-annotations-full/annotations/${locale}/annotations.json`;

/** CLDR's annotations for one locale: name and keywords by character. */
async function annotations(locale) {
    const [plain, derived] = await Promise.all([text(cldr("plain", locale)), text(cldr("derived", locale))]);
    const merged = new Map();
    for (const source of [JSON.parse(plain).annotations, JSON.parse(derived).annotationsDerived]) {
        for (const [char, entry] of Object.entries(source.annotations)) {
            merged.set(char.replace(/️/g, ""), { name: entry.tts?.[0] ?? "", keywords: entry.default ?? [] });
        }
    }
    return merged;
}

const fromHex = (codes) => String.fromCodePoint(...codes.map((code) => parseInt(code, 16)));
const clean = (value) => value.replace(/[\t\n]/g, " ").trim();

/** A name in UnicodeData's capitals, as words: "LEFTWARDS ARROW" -> "leftwards arrow". */
const lowerName = (name) => name.toLowerCase();

async function main() {
    const [emojiTest, unicodeData] = await Promise.all([
        text(`https://unicode.org/Public/emoji/${EMOJI_VERSION}/emoji-test.txt`),
        text(`https://unicode.org/Public/${UCD_VERSION}/ucd/UnicodeData.txt`)
    ]);
    const notes = {};
    for (const [locale, name] of Object.entries(LOCALES)) notes[locale] = await annotations(name);

    /** @type {{ char: string, group: string, tone: boolean, names: Record<string, string> }[]} */
    const entries = [];
    const seen = new Set();
    const fully = new Set();
    let group = "";
    const rows = [];
    for (const line of emojiTest.split("\n")) {
        const heading = /^# group: (.+)$/.exec(line);
        if (heading) group = EMOJI_GROUPS[heading[1].trim()] ?? "";
        const row = /^([0-9A-F ]+?)\s*; fully-qualified\s*# \S+ E(\d+\.\d+) (.+)$/.exec(line);
        if (!row || !group) continue;
        const codes = row[1].split(" ");
        fully.add(codes.join(" "));
        if (Number(row[2]) > Number(EMOJI_VERSION)) continue;
        rows.push({ codes, group, name: row[3] });
    }
    for (const { codes, group: rowGroup, name } of rows) {
        // Toned forms are drawn from their base, not listed.
        if (codes.some((code) => TONES.includes(code))) continue;
        const char = fromHex(codes);
        const toned = TONES.every((tone) => {
            const [first, ...rest] = codes;
            const tail = rest[0] === "FE0F" ? rest.slice(1) : rest;
            return fully.has([first, tone, ...tail].join(" "));
        });
        seen.add(char.replace(/️/g, ""));
        entries.push({ char, group: rowGroup, tone: toned, english: name });
    }

    const names = new Map();
    for (const line of unicodeData.split("\n")) {
        const [hex, name, category] = line.split(";");
        if (!hex || !name || name.startsWith("<")) continue;
        // Letters, controls, spaces and format characters draw nothing worth a tile.
        if (/^(L|C|Z|M)/.test(category ?? "")) continue;
        names.set(parseInt(hex, 16), name);
    }
    for (const [category, blocks] of Object.entries(SYMBOL_BLOCKS)) {
        for (const [from, to = from] of blocks) {
            for (let code = from; code <= to; code += 1) {
                const name = names.get(code);
                const char = String.fromCodePoint(code);
                if (!name || seen.has(char)) continue;
                seen.add(char);
                entries.push({ char, group: category, tone: false, english: lowerName(name) });
            }
        }
    }

    const locales = Object.keys(LOCALES);
    const lines = entries.map((entry) => {
        const key = entry.char.replace(/️/g, "");
        const fields = [entry.char, entry.group, entry.tone ? "1" : ""];
        for (const locale of locales) {
            const note = notes[locale].get(key);
            const name = clean(locale === "en-US" ? entry.english : note?.name || "");
            const words = (note?.keywords ?? [])
                .map(clean)
                .filter((word) => word && word.toLowerCase() !== name.toLowerCase())
                .slice(0, MAX_KEYWORDS);
            fields.push(name, words.join("|"));
        }
        return JSON.stringify(fields.join("\t"));
    });

    const out = fileURLToPath(new URL("../src/lib/emoji/catalog-data.ts", import.meta.url));
    await writeFile(
        out,
        [
            "/**",
            ` * Generated by scripts/emoji-catalog.mjs from Unicode ${EMOJI_VERSION} (emoji-test.txt,`,
            ` * UnicodeData.txt ${UCD_VERSION}) and CLDR ${CLDR_VERSION} annotations. Do not edit by hand.`,
            " *",
            " * One line per tile: character, category, \"1\" when it takes a skin tone, then",
            ` * name and "|"-separated keywords for each of ${locales.join(", ")}.`,
            " */",
            "",
            `export const CATALOG_LOCALES = ${JSON.stringify(locales)} as const;`,
            "",
            "export const CATALOG_LINES: readonly string[] = [",
            lines.map((line) => `    ${line}`).join(",\n"),
            "];",
            ""
        ].join("\n")
    );
    console.log(`${entries.length} entries -> ${out}`);
}

await main();
