/**
 * The pay screen, the kitchen tickets and the delivery board are drawn only
 * with design tokens, and every pair of them a reader depends on holds WCAG AA
 * (4.5:1) in every theme a person can pick: dark, light, system (both ways),
 * midnight and graphite (owner, 2026-12-07). The pairs are the ones the
 * screens draw; the sources are checked for palette colors that would skip
 * the themes.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THEMES, tokenContrast } from "../helpers/theme-tokens";

/** [what, text token, fill token, alpha]: the readable pairs on these screens. */
const PAIRS: ReadonlyArray<readonly [string, string, string, number]> = [
    ["pay: a picked tile", "foreground", "primary", 0.1],
    ["pay: any other tile, the amounts", "foreground", "background", 1],
    ["pay: the labels over the amounts", "muted-foreground", "background", 1],
    ["pay: change to give, highlighted", "foreground", "primary", 0.1],
    ["pay: short of the total", "danger-ink", "background", 1],
    ["pay: the Charge button", "primary-foreground", "primary", 1],
    ["kitchen: waited 20 minutes", "danger-foreground", "danger-solid", 1],
    ["kitchen: waited 10 minutes", "warning-foreground", "warning-solid", 1],
    ["kitchen: on time", "foreground", "success-soft", 1],
    ["kitchen: remake badge", "warning-ink", "warning-soft", 1],
    ["kitchen: a line's note", "warning-ink", "background", 1],
    ["kitchen: dish of a set menu", "foreground", "background", 1],
    ["delivery: paid and delivered badges", "success-ink", "success-soft", 1],
    ["delivery: late badge", "danger-foreground", "danger-solid", 1],
    ["delivery: change to carry", "warning-ink", "background", 1],
    ["sold out: count badge", "danger-ink", "danger-soft", 1],
    ["extras: almost out", "warning-ink", "warning-soft", 1],
    ["delivery: address strip", "foreground", "primary", 0.1]
];

describe("contrast in every theme", () => {
    for (const [what, text, fill, alpha] of PAIRS)
        it(what, () => {
            for (const [theme, values] of Object.entries(THEMES)) expect(tokenContrast(values, text, fill, alpha), `${what} in ${theme}`).toBeGreaterThanOrEqual(4.5);
        });
});

describe("tokens only", () => {
    const files = ["till-screen.tsx", "kitchen-screen.tsx", "delivery-screen.tsx", "delivery-parts.tsx", "extras-till.tsx", "sold-out-panel.tsx", "order-type-band.tsx", "area-hours.tsx"];
    const palette = /\b(?:bg|text|border|ring|from|to|via|fill|stroke)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|white|black)(?:-\d{2,3})?\b/;
    for (const file of files)
        it(`${file} names no palette color and no bg-elevated`, () => {
            const source = readFileSync(join(process.cwd(), `../hospitality/src/screens/${file}`), "utf8");
            expect(source.match(palette)?.[0] ?? null, file).toBeNull();
            expect(source, file).not.toMatch(/\bbg-elevated\b/);
            expect(source, file).not.toMatch(/\btext-destructive\b|\bbg-destructive\b/);
        });
});
