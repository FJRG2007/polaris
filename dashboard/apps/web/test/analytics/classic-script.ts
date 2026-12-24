/**
 * The page scripts under public/ are plain browser files with no build step, and the
 * package is an ES module, so `require` would load them as modules and find nothing
 * exported. They are read as text and run the way a browser would, with `module`
 * provided so the helpers they offer to tests are returned.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";

export function loadClassicScript<T>(file: string): T {
    const source = readFileSync(join(process.cwd(), "public", file), "utf8");
    const holder: { exports: unknown } = { exports: {} };
    new Function("module", source)(holder);
    return holder.exports as T;
}
