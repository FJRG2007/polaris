/**
 * A region that is waiting shows the shape of what is coming, not a spinner.
 *
 * A centered spinner in place of a list or a card body says nothing about what
 * will land there, and the region jumps when it does. The screens draw their
 * chrome at once and put skeletons (`Skeleton`, `RowSkeletons`) only where the
 * data goes. A spinner beside text in a button or a status line is fine; a
 * spinner that is the whole loading branch is what this refuses. A spinner
 * with its own label is a status icon, and one laid `absolute` over content
 * already on screen keeps that content's shape, so neither counts.
 *
 * Every app's `src` is scanned (the extension excluded - it renders outside
 * the shell), however the box's class is written.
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

/** A loading branch that is a box holding a spinner and nothing else. */
const SPINNER_ONLY =
    /(?:\?|return|&&)\s*\(\s*<(div|p|span|li)\b((?:[^>"{]|"[^"]*"|\{[^}]*\})*)>\s*<(?:Loader2|Spinner|Loader)\b[^>]*\/>\s*<\/\1>\s*\)/g;

/** A labelled status icon, or an overlay on content already drawn. */
const EXEMPT = /aria-label|\babsolute\b/;

function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return files(path);
        return path.endsWith(".tsx") ? [path] : [];
    });
}

describe("loading regions", () => {
    it("are skeletons, not a lone spinner", () => {
        const found: string[] = [];
        for (const file of ROOTS.flatMap(files)) {
            const source = readFileSync(file, "utf8");
            for (const match of source.matchAll(SPINNER_ONLY)) {
                if (EXEMPT.test(match[2])) continue;
                found.push(
                    `${relative(DASHBOARD, file)}:${source.slice(0, match.index).split("\n").length}`
                );
            }
        }
        expect(found).toEqual([]);
    });
});
