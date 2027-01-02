/**
 * Every color a screen names exists in the Tailwind preset, and the raw palette
 * only shrinks.
 *
 * The preset (`packages/ui/src/tailwind-preset.ts`) has no `destructive`,
 * `popover`, `secondary`, `input`, `info` or `error`. Those are other design
 * systems' names, and a class such as `text-destructive` compiles to nothing,
 * with no warning: an error message under a field was drawn in the body color,
 * indistinguishable from the text around it. The danger color is `danger`
 * (`text-danger`, `bg-danger-soft`, `border-danger-edge`).
 *
 * A palette hue (`text-red-500`, `bg-emerald-600`) does compile, but it is the
 * same on every theme - dark, light, system, midnight, graphite - where a token
 * from tokens.css is set per theme. The existing ones are not rewritten in one
 * go; each app's count is frozen below and may only go down.
 */

import { describe, expect, it } from "vitest";
import { join, relative, resolve } from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";

const DASHBOARD = resolve(import.meta.dirname, "../../../..");

/** Every app's sources and the shared UI package, keyed by where they live. */
function roots(): Record<string, string> {
    const found: Record<string, string> = {};
    for (const name of readdirSync(join(DASHBOARD, "apps")))
        found[`apps/${name}`] = join(DASHBOARD, "apps", name, "src");
    found["packages/ui"] = join(DASHBOARD, "packages/ui/src");
    return Object.fromEntries(
        Object.entries(found).filter(([, dir]) => {
            try {
                return statSync(dir).isDirectory();
            } catch {
                return false;
            }
        })
    );
}

function* sources(dir: string): Generator<string> {
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) yield* sources(path);
        else if (/\.tsx?$/.test(name)) yield path;
    }
}

/** Utilities that take a color. `shadow-*` is left out: the preset names its shadows (`shadow-popover`). */
const UTILITY =
    "(?:bg|text|border|ring|fill|stroke|from|via|to|divide|outline|caret|decoration|placeholder)";

/** Color names the preset never defines, with or without a `-foreground`. A CSS
 *  variable another document is handed (`--color-text-secondary`) is no class. */
const UNDEFINED_COLOR = new RegExp(
    `(?<!--color-)\\b${UTILITY}-(?:destructive|popover|secondary|input|info|error)(?:-foreground)?\\b`,
    "g"
);

/** A Tailwind palette hue at one of its steps. */
const PALETTE_COLOR = new RegExp(
    `\\b(?:${UTILITY}|shadow|accent)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\\b`,
    "g"
);

/**
 * Files still carrying an undefined color while another branch rewrites them.
 * The Hospitality POS branch replaces these; an entry here may only be removed.
 */
const PENDING_UNDEFINED = new Set<string>([
    "apps/hospitality/src/screens/cash-drawer-panel.tsx",
    "apps/hospitality/src/screens/check-customer.tsx",
    "apps/hospitality/src/screens/clock-screen.tsx",
    "apps/hospitality/src/screens/customers-screen.tsx",
    "apps/hospitality/src/screens/extras-panel.tsx",
    "apps/hospitality/src/screens/extras-till.tsx",
    "apps/hospitality/src/screens/floor-plan.tsx",
    "apps/hospitality/src/screens/image-library-dialog.tsx",
    "apps/hospitality/src/screens/invoice-book.tsx",
    "apps/hospitality/src/screens/invoice-fields.tsx",
    "apps/hospitality/src/screens/invoice-request.tsx",
    "apps/hospitality/src/screens/menu-product-list.tsx",
    "apps/hospitality/src/screens/modifier-editor.tsx",
    "apps/hospitality/src/screens/past-z-reports.tsx",
    "apps/hospitality/src/screens/payment-settings.tsx",
    "apps/hospitality/src/screens/pickup-status.tsx",
    "apps/hospitality/src/screens/pin-pad.tsx",
    "apps/hospitality/src/screens/product-extras.tsx",
    "apps/hospitality/src/screens/reports-screen.tsx",
    "apps/hospitality/src/screens/self-order.tsx",
    "apps/hospitality/src/screens/service-screen.tsx",
    "apps/hospitality/src/screens/set-menu-editor.tsx",
    "apps/hospitality/src/screens/staff-gate.tsx",
    "apps/hospitality/src/screens/station-messages.tsx",
    "apps/hospitality/src/screens/stock-counts.tsx",
    "apps/hospitality/src/screens/stock-items.tsx",
    "apps/hospitality/src/screens/stock-ledger.tsx",
    "apps/hospitality/src/screens/stock-purchasing.tsx",
    "apps/hospitality/src/screens/stock-recipes.tsx",
    "apps/hospitality/src/screens/stock-shared.tsx",
    "apps/hospitality/src/screens/till-screen.tsx",
    "apps/hospitality/src/screens/void-log-panel.tsx"
]);

/** Palette classes per app on the day this was frozen. Lower a number when you remove some. */
const PALETTE_CEILING: Record<string, number> = {
    "apps/arcade": 1,
    "apps/crm": 9,
    "apps/finance": 25,
    "apps/game-servers": 11,
    "apps/hospitality": 398,
    "apps/places": 2,
    "apps/site": 3,
    "apps/web": 124,
    "packages/ui": 54
};

const files = Object.entries(roots()).flatMap(([owner, dir]) =>
    [...sources(dir)].map((path) => ({
        owner,
        name: relative(DASHBOARD, path).split("\\").join("/"),
        text: readFileSync(path, "utf8")
    }))
);

describe("color tokens", () => {
    it("found the dashboard's sources", () => {
        expect(files.length).toBeGreaterThan(500);
    });

    it("are only the ones the preset defines", () => {
        const found = files
            .filter((file) => !PENDING_UNDEFINED.has(file.name))
            .flatMap((file) =>
                [...file.text.matchAll(UNDEFINED_COLOR)].map((match) => `${file.name}: ${match[0]}`)
            );
        expect(found).toEqual([]);
    });

    it("never add a raw palette hue to an app", () => {
        const counts: Record<string, number> = {};
        for (const file of files) {
            const count = [...file.text.matchAll(PALETTE_COLOR)].length;
            if (count) counts[file.owner] = (counts[file.owner] ?? 0) + count;
        }
        const over = Object.entries(counts)
            .filter(([owner, count]) => count > (PALETTE_CEILING[owner] ?? 0))
            .map(
                ([owner, count]) =>
                    `${owner}: ${count} palette classes, ceiling ${PALETTE_CEILING[owner] ?? 0}`
            );
        expect(over, "use a token from tokens.css instead of a palette hue").toEqual([]);
    });
});
