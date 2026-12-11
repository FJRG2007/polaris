/**
 * A region that is waiting shows the shape of what is coming, not a spinner.
 *
 * A centered spinner in place of a list or a card body says nothing about what
 * will land there, and the region jumps when it does. The screens draw their
 * chrome at once and put skeletons (`Skeleton`, `RowSkeletons`) only where the
 * data goes. A spinner beside text in a button or a status line is fine; a
 * spinner that is the whole loading branch is what this refuses.
 */

import { describe, expect, it } from "vitest";
import { join, relative, resolve } from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";

const WEB = resolve(import.meta.dirname, "../..");
const ROOTS = [join(WEB, "src/app"), join(WEB, "src/components")];

/** A loading branch that is a centered box holding a spinner and nothing else. */
const SPINNER_ONLY =
    /(?:\?|return|&&)\s*\(\s*<(div|p|span|li)\b[^>]*className="[^"]*(?:justify-center|place-items-center|place-content-center)[^"]*"[^>]*>\s*<(?:Loader2|Spinner|Loader)\b[^>]*\/>\s*<\/\1>\s*\)/g;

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
                found.push(`${relative(WEB, file)}:${source.slice(0, match.index).split("\n").length}`);
            }
        }
        expect(found).toEqual([]);
    });
});
