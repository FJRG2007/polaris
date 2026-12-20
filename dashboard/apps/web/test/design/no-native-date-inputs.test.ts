/**
 * A date, a time or a date and time is drawn as Polaris's calendar field. `<Input
 * type="date">` already becomes one; a raw `<input type="date">` would bring the
 * browser's own control back, which ignores the theme and differs per browser.
 */

import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";

const DASHBOARD = join(__dirname, "../../../..");
const ROOTS = ["apps", "packages"].map((one) => join(DASHBOARD, one));
/** The one place allowed to draw the native time control, styled. */
const ALLOWED = new Set(["packages/ui/src/components/date-input.tsx"]);
const RAW = /<input\b[^>]*\btype=(?:"|\{")(?:date|time|datetime-local)(?:"|"\})/s;

function sources(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "test" || name === "dist" || name.startsWith(".")) continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) sources(path, out);
        else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) out.push(path);
    }
    return out;
}

describe("date fields", () => {
    it("never use the browser's own date or time control", () => {
        const found = ROOTS.flatMap((root) => sources(root))
            .map((path) => relative(DASHBOARD, path).replaceAll("\\", "/"))
            .filter((path) => !ALLOWED.has(path))
            .filter((path) => RAW.test(readFileSync(join(DASHBOARD, path), "utf8")));
        expect(found).toEqual([]);
    });
});
