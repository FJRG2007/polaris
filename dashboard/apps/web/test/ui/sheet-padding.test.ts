/**
 * A side sheet that pads itself keeps that padding on a tablet and up. The
 * shared `SheetContent` sets `sm:p-0` (its phone padding is the safe area), and
 * a caller's plain `p-4` does not replace a breakpoint class - so from `sm` up
 * the content sat against the sheet's edges. Hospitality's check note and
 * kitchen notes were laid out that way. A caller that pads its sheet says so for
 * `sm` too.
 */

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SOURCES = ["apps", "packages"];

function sources(dir: string): string[] {
    const found: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) found.push(...sources(path));
        else if (entry.name.endsWith(".tsx")) found.push(path);
    }
    return found;
}

/** The plain `className` of each `<SheetContent>`, with where it is. */
function sheetClasses(text: string): { at: number; className: string }[] {
    const found: { at: number; className: string }[] = [];
    const opening = /<SheetContent\b/g;
    for (let match = opening.exec(text); match; match = opening.exec(text)) {
        const rest = text.slice(match.index, match.index + 2000);
        const end = rest.search(/>/);
        const className = /className="([^"]*)"/.exec(rest);
        if (className && (end < 0 || className.index < end)) found.push({ at: match.index, className: className[1] ?? "" });
    }
    return found;
}

/** A padding that covers the whole box or its sides, without a breakpoint. */
const PLAIN_PADDING = /(?:^|\s)p[xy]?-(?!0\b)[\w.[\]]+/;
const SM_PADDING = /(?:^|\s)sm:p[xy]?-/;

describe("side sheets", () => {
    it("keep their own padding from a tablet up", () => {
        const offenders: string[] = [];
        for (const base of SOURCES) {
            for (const file of sources(join(ROOT, base))) {
                const text = readFileSync(file, "utf8");
                if (!text.includes("<SheetContent")) continue;
                for (const { at, className } of sheetClasses(text)) {
                    if (PLAIN_PADDING.test(className) && !SM_PADDING.test(className)) {
                        const line = text.slice(0, at).split("\n").length;
                        offenders.push(`${file.slice(ROOT.length).replace(/\\/g, "/")}:${line}`);
                    }
                }
            }
        }
        expect(offenders).toEqual([]);
    });
});
