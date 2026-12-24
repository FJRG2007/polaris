/**
 * Settings screens sit in one centered column.
 *
 * A screen under Management or Account that draws its own column does it as
 * `mx-auto flex w-full max-w-* flex-col`: centered in the content area, header
 * included, and full width up to its cap whatever its parent lays out as. A
 * column missing `w-full` shrinks to its content inside a flex or grid parent and
 * drifts off center; one missing `mx-auto` sits against the rail. The narrow
 * screens of one group share one width, so moving between them does not move
 * the column.
 */

import { describe, expect, it } from "vitest";
import { join, relative, resolve } from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";

const APP = resolve(import.meta.dirname, "../../src/app/(app)");

function* pages(dir: string): Generator<string> {
    for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) yield* pages(path);
        else if (name === "page.tsx") yield path;
    }
}

const rel = (file: string) => relative(APP, file).split("\\").join("/");

/** The first `<div className="...">` the default export renders, if any. */
function rootColumn(file: string): string | null {
    const text = readFileSync(file, "utf8");
    const start = text.indexOf("export default");
    if (start < 0) return null;
    return /<div className="([^"]*)"/.exec(text.slice(start))?.[1] ?? null;
}

const SCREENS = [...pages(join(APP, "admin")), ...pages(join(APP, "account"))];

describe("settings screen columns", () => {
    it("a centered column is full width up to its cap", () => {
        const drifting = SCREENS.filter((file) => {
            const column = rootColumn(file);
            if (!column || !/\bmx-auto\b/.test(column)) return false;
            return !/\bw-full\b/.test(column) || !/\bmax-w-/.test(column);
        }).map(rel);
        expect(drifting).toEqual([]);
    });

    it("the narrow Management screens share one width", () => {
        const widths = [
            "badges",
            "security",
            "sso",
            "settings",
            "privacy",
            "retention",
            "updates",
            "uploads"
        ].map(
            (name) =>
                /\bmax-w-(\w+)/.exec(rootColumn(join(APP, "admin", name, "page.tsx")) ?? "")?.[1]
        );
        expect(new Set(widths)).toEqual(new Set(["2xl"]));
    });
});
