/**
 * An app's browser half is compiled for the browsers the dashboard is compiled
 * for. It used to be `es2022`, which left in syntax Safari before 16.4 cannot
 * parse - a lookbehind in Hospitality, a class static block in Translate's PDF
 * reader - and a module that does not parse is a part that never loads on that
 * phone (BUG-0206).
 */

import { transform } from "esbuild";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const DASHBOARD = resolve(__dirname, "../../../..");
const BUILD = join(DASHBOARD, "packages/app-host/bundler/build.mjs");
const { BROWSER_TARGET } = (await import(pathToFileURL(BUILD).href)) as { BROWSER_TARGET: string[] };

/** Next's own list, the one the dashboard's pages are compiled for. */
const NEXT_TARGETS = createRequire(__filename)("next/dist/shared/lib/modern-browserslist-target") as string[];

/** `chrome 64` -> `chrome64`, the way esbuild names an engine. */
const asEsbuild = (entry: string) => entry.replace(/\s+/g, "");

describe("the browsers an app bundle is compiled for", () => {
    it("is the dashboard's own list, with Safari at the lowest esbuild can reach", () => {
        for (const entry of NEXT_TARGETS.map(asEsbuild)) {
            if (entry.startsWith("safari")) continue;
            expect(BROWSER_TARGET).toContain(entry);
        }
        expect(NEXT_TARGETS.map(asEsbuild)).toContain("safari12");
        expect(BROWSER_TARGET).toContain("safari14.1");
        expect(BROWSER_TARGET).toContain("ios14.5");
    });

    it("is what the browser half is built with", () => {
        const source = readFileSync(BUILD, "utf8");
        const browser = source.slice(source.indexOf('platform: "browser"'));
        expect(browser.slice(0, 200)).toContain("target: BROWSER_TARGET");
        expect(source).not.toMatch(/platform: "browser",\s*target: "es20\d\d"/);
    });

    it("leaves nothing an iPhone on iOS 15 cannot parse", async () => {
        const code = [
            "export class Reader { static { this.ready = true; } #seen = 0; static has(o) { return #seen in o; } }",
            "export const firstField = (line) => line.split(/(?<!\\\\),/)[0];",
            "export const last = (list) => list?.at?.(-1) ?? null;",
            "export let cache; cache ??= new Map();"
        ].join("\n");
        const { code: out } = await transform(code, { target: BROWSER_TARGET, format: "esm", minify: true });
        expect(out).not.toMatch(/static\s*\{/);
        expect(out).not.toMatch(/#\w+ in /);
        expect(out).not.toMatch(/\/\(\?<[!=]/);
        expect(out).not.toContain("??=");
        expect(out).toContain('new RegExp("(?<!');
    });
});
