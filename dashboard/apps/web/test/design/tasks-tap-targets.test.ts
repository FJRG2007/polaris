/**
 * Small controls in Tasks answer a thumb.
 *
 * Tasks draws its icon buttons at 20-28px so a dense row stays dense, which a
 * mouse hits and a finger misses. A button whose own classes make it that small
 * carries `tap-target` (globals.css), which widens the area that takes a tap to
 * 44px on a touch screen without moving anything on screen.
 */

import { describe, expect, it } from "vitest";
import { join, relative, resolve } from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";

const WEB = resolve(import.meta.dirname, "../..");
const TASKS = join(WEB, "src/app/(app)/tasks");

const SMALL = /(?<![\w:-])(p-0\.5|p-1|p-1\.5|size-5|size-6|size-7|h-5|h-6|h-7)(?![\w.-])/;
/** A `<button ...>` opening tag, attributes and one level of nested braces included. */
const BUTTON = /<button\b(?:[^>{}]|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*>/g;
const CLASS = /className="([^"]*)"/;

function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return files(path);
        return path.endsWith(".tsx") ? [path] : [];
    });
}

describe("Tasks tap targets", () => {
    it("gives every small button a touch-sized hit area", () => {
        const missing: string[] = [];
        for (const file of files(TASKS)) {
            const source = readFileSync(file, "utf8");
            for (const match of source.matchAll(BUTTON)) {
                const classes = CLASS.exec(match[0])?.[1];
                if (!classes || !SMALL.test(classes) || classes.includes("tap-target")) continue;
                const line = source.slice(0, match.index).split("\n").length;
                missing.push(`${relative(WEB, file)}:${line}`);
            }
        }
        expect(missing).toEqual([]);
    });

    it("defines the hit area for coarse pointers only", () => {
        const css = readFileSync(join(WEB, "src/app/globals.css"), "utf8");
        expect(css).toMatch(/@media \(pointer: coarse\) \{[\s\S]*\.tap-target::after/);
    });

    it("keeps a later neighbor's hit area off the control before it", () => {
        const css = readFileSync(join(WEB, "src/app/globals.css"), "utf8");
        expect(css).toMatch(
            /\.tap-target ~ \.tap-target::after,\s*\.tap-target ~ \* > \.tap-target::after \{[^}]*inset-inline-start: 0;/
        );
    });

    it("keeps a hit area from scrolling the box it sits in sideways", () => {
        const css = readFileSync(join(WEB, "src/app/globals.css"), "utf8");
        expect(css).toMatch(/\.overflow-y-auto:has\(\.tap-target\)[^{]*\{\s*overflow-x: hidden;/);
        expect(css).toMatch(/\.overflow-x-auto:has\(\.tap-target\)[^{]*\{\s*overflow-y: hidden;/);
    });
});
