// @vitest-environment jsdom
/**
 * `dark:` follows the theme the tokens draw.
 *
 * Dark is the default theme and puts no class on `<html>` (`themeClass`), so a
 * `dark:` that waited for a `.dark` class never applied: the hospitality menu's
 * product tiles kept their pale daylight fill (`bg-slate-50`) under the dark
 * theme's white text, white on white. This compiles a class with the dashboard's
 * own Tailwind config and asks the browser which theme roots it reaches.
 */

import path from "node:path";
import postcss from "postcss";
import tailwindcss from "tailwindcss";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { THEME_IDS, themeClass } from "@polaris/core";

const require = createRequire(import.meta.url);
const loadConfig = require("tailwindcss/loadConfig") as (file: string) => Record<string, unknown>;
const config = loadConfig(path.resolve(import.meta.dirname, "../../tailwind.config.ts"));

async function compile(classes: string): Promise<string> {
    const result = await postcss([tailwindcss({ ...config, content: [{ raw: `<div class="${classes}"></div>`, extension: "html" }] })]).process(
        "@tailwind utilities;",
        { from: undefined }
    );
    return result.css;
}

/** The selectors of every rule for one escaped class, split into the plain one and the one under the dark-scheme media query. */
function selectors(css: string): { plain: string[]; media: string[] } {
    const root = postcss.parse(css);
    const plain: string[] = [];
    const media: string[] = [];
    root.walkRules((rule) => {
        if (!rule.selector.includes("dark\\:bg-slate-500")) return;
        const parent = rule.parent;
        if (parent?.type === "atrule" && (parent as postcss.AtRule).params.includes("prefers-color-scheme: dark")) media.push(rule.selector);
        else plain.push(rule.selector);
    });
    return { plain, media };
}

function tile(theme: string): Element {
    document.documentElement.className = theme;
    document.body.innerHTML = '<div class="dark:bg-slate-500/10"></div>';
    return document.body.firstElementChild!;
}

describe("dark: variant", () => {
    it("applies on every dark theme, never on light, and on system only under a dark scheme", async () => {
        const { plain, media } = selectors(await compile("dark:bg-slate-500/10"));
        expect(plain.length).toBeGreaterThan(0);
        expect(media.length).toBeGreaterThan(0);
        for (const theme of THEME_IDS) {
            const element = tile(themeClass(theme));
            const always = plain.some((s) => element.matches(s));
            const onDarkScheme = media.some((s) => element.matches(s));
            if (theme === "light") expect([always, onDarkScheme]).toEqual([false, false]);
            else if (theme === "system") expect([always, onDarkScheme]).toEqual([false, true]);
            else expect([theme, always]).toEqual([theme, true]);
        }
    });

    it("outranks the daylight fill it pairs with", async () => {
        const css = await compile("bg-slate-50 dark:bg-slate-500/10");
        // One class plus the :not(:is(...)) of a class beats a single class, whatever the order.
        expect(css).toContain(".dark\\:bg-slate-500\\/10:not(:is(.light, .system) *)");
    });
});
