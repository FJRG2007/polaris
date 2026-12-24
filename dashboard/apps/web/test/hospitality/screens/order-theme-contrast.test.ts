/**
 * The order screen's new parts (the action bar, the table badge, the kitchen
 * notes panel, the bill split) are drawn only in design tokens, and every
 * text/surface pair they use reads at WCAG AA (4.5:1) in every theme Polaris
 * offers: dark, light, system (either way), midnight and graphite. The values
 * are read from the token sheet itself, so a theme that changes a token is
 * checked again.
 */

import fs from "node:fs";
import path from "node:path";
import { THEME_IDS } from "@polaris/core";
import { describe, expect, it } from "vitest";
import { CATEGORY_FILL, CATEGORY_INK, SWATCH } from "@polaris-app/hospitality/src/screens/swatch";

const tokens = fs.readFileSync(path.resolve(__dirname, "../../../../../packages/ui/src/styles/tokens.css"), "utf8");
const screens = path.resolve(__dirname, "../../../../hospitality/src/screens");
const NEW_FILES = ["order-action-bar.tsx", "kitchen-notes-sheet.tsx", "bill-split-dialog.tsx", "pda-browse.tsx"];

/** The declarations of the first rule whose selector is exactly `selector`, braces counted. */
function block(selector: string, from = 0): Record<string, string> {
    const start = tokens.indexOf(`${selector} {`, from);
    if (start < 0) throw new Error(`no ${selector} in tokens.css`);
    let depth = 0;
    let end = start;
    for (let i = tokens.indexOf("{", start); i < tokens.length; i++) {
        if (tokens[i] === "{") depth++;
        else if (tokens[i] === "}" && --depth === 0) {
            end = i;
            break;
        }
    }
    const body = tokens.slice(start, end);
    return Object.fromEntries([...body.matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

const dark = block(":root");
const light = block(":root.light");
const THEMES: Record<string, Record<string, string>> = {
    dark,
    light: { ...dark, ...light },
    // `system` is the dark set until the machine prefers light, then the light one.
    "system (dark)": dark,
    "system (light)": { ...dark, ...block(":root.system", tokens.indexOf("prefers-color-scheme: light")) },
    midnight: { ...dark, ...block(":root.midnight") },
    graphite: { ...dark, ...block(":root.graphite") }
};

function rgb(value: string): [number, number, number] {
    const m = /^(-?[\d.]+)\s+([\d.]+)%\s+([\d.]+)%$/.exec(value);
    if (!m) throw new Error(`not an HSL triple: ${value}`);
    const h = Number(m[1]) / 360;
    const s = Number(m[2]) / 100;
    const l = Number(m[3]) / 100;
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    const hue = (t: number) => {
        const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
        if (x < 1 / 6) return p + (q - p) * 6 * x;
        if (x < 1 / 2) return q;
        if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
        return p;
    };
    return s === 0 ? [l, l, l] : [hue(h + 1 / 3), hue(h), hue(h - 1 / 3)];
}

const luminance = (c: [number, number, number]) => {
    const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string) => {
    const [x, y] = [luminance(rgb(a)), luminance(rgb(b))].sort((m, n) => n - m) as [number, number];
    return (x + 0.05) / (y + 0.05);
};

/** [text, surface] as the new parts draw them. */
const PAIRS: Array<[string, string]> = [
    ["primary-foreground", "primary"], // the table badge, a filled Send / Charge
    ["foreground", "background"], // bar labels, part amounts
    ["muted-foreground", "background"], // hints, the % sign
    ["background", "foreground"], // a picked course, mode or "Send later"
    ["foreground", "muted"], // a pressed bar action, a paid part
    ["muted-foreground", "muted"], // a phone tab that is not open, on its track
    ["danger-ink", "background"], // Remove, Remove all, a bad percentage
    ["success-ink", "background"], // a part marked paid
    ["warning-ink", "background"] // what is left to assign
];

describe("hospitality order screen in every theme", () => {
    it("checks every theme Polaris offers", () => {
        for (const id of THEME_IDS) expect(Object.keys(THEMES).some((k) => k.startsWith(id))).toBe(true);
    });

    for (const [theme, values] of Object.entries(THEMES)) {
        it(`reads at AA in ${theme}`, () => {
            const low = PAIRS.flatMap(([text, surface]) => {
                const ratio = contrast(values[text]!, values[surface]!);
                return ratio < 4.5 ? [`${text} on ${surface}: ${ratio.toFixed(2)}`] : [];
            });
            expect(low).toEqual([]);
        });
    }

    it("draws the new parts in tokens only: no palette colors, hex values or elevated panels", () => {
        for (const file of NEW_FILES) {
            const text = fs.readFileSync(path.join(screens, file), "utf8");
            expect(text, file).not.toMatch(/\b(?:text|bg|border|ring)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)(?:-\d{2,3})?\b/);
            expect(text, file).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
            expect(text, file).not.toContain("bg-elevated");
        }
    });
});

describe("hospitality category tokens", () => {
    it("gives every category color a fill", () => {
        expect(Object.keys(CATEGORY_FILL).sort()).toEqual(Object.keys(SWATCH).sort());
    });

    // A chip or a photo-less tile carries its own fill and ink, so its label reads the same in every theme.
    for (const [hue, fill] of Object.entries(CATEGORY_FILL)) {
        it(`keeps the label on ${hue} at AA`, () => {
            expect(contrast(CATEGORY_INK, fill)).toBeGreaterThanOrEqual(4.5);
        });
    }

    it("rings the open category in theme ink that stands out in every theme", () => {
        for (const [theme, values] of Object.entries(THEMES)) expect(contrast(values.foreground!, values.background!), theme).toBeGreaterThanOrEqual(4.5);
    });
});
