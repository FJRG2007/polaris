/**
 * A choice among a few options is drawn by the design system's `RadioGroup`, never
 * by the browser's own round button.
 *
 * A bare `<input type="radio">` is unstyled, ignores the dark theme and cannot carry
 * a description under its label. Every app's `src` is scanned (the extension
 * excluded - it renders outside the shell); `RadioGroup` and `RadioMark` in
 * `packages/ui` are the way to ask for one.
 */

import { describe, expect, it } from "vitest";
import { join, relative, resolve } from "node:path";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

const DASHBOARD = resolve(import.meta.dirname, "../../../..");
const APPS = join(DASHBOARD, "apps");
const ROOTS = readdirSync(APPS)
    .filter((app) => app !== "extension")
    .map((app) => join(APPS, app, "src"))
    .filter((dir) => existsSync(dir));

const NATIVE_RADIO = /<input\b[^>]*\btype\s*=\s*(?:"radio"|'radio'|\{\s*["']radio["']\s*\})/;

function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return files(path);
        return /\.tsx?$/.test(path) ? [path] : [];
    });
}

describe("choice controls", () => {
    it("are the design system's RadioGroup, not a native radio input", () => {
        const found: string[] = [];
        for (const file of ROOTS.flatMap(files)) {
            const source = readFileSync(file, "utf8");
            // The tag's attributes may sit on the lines after `<input`.
            for (const match of source.matchAll(/<input\b[\s\S]*?\/>/g)) {
                if (!NATIVE_RADIO.test(match[0].replace(/\s+/g, " "))) continue;
                found.push(
                    `${relative(DASHBOARD, file)}:${source.slice(0, match.index).split("\n").length}`
                );
            }
        }
        expect(found).toEqual([]);
    });
});
