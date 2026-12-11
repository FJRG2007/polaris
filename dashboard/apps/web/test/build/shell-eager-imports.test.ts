/**
 * What every signed-in page parses before it can paint (BUG-0334).
 *
 * The (app) layout and its frame (`AppChrome`) are in the first load of every
 * screen, on a phone at every cold start. Polar's chat (`polar-panel.tsx`) and
 * the device key exchange's crypto are hundreds of kilobytes that only matter
 * once the panel opens or a key is asked for, so they are reached through a
 * dynamic `import()` from the shell, never a static one. This walks the static
 * import graph from the layout the way the bundler does - `import type` and
 * `import()` excluded - and fails when one of them is back in it.
 */

import { describe, expect, it } from "vitest";
import { dirname, join, resolve } from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";

const SRC = resolve(__dirname, "../../src");
const ENTRIES = ["app/(app)/layout.tsx", "components/app-chrome.tsx"];
/** Loaded on demand only: the module, and where it is loaded instead. */
const LAZY = [
    "components/polar/polar-panel.tsx",
    "lib/chat/e2ee/device-handover-client.ts"
];

function fileFor(base: string): string | null {
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")])
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    return null;
}

/** The project files a module imports statically: values, not types, not `import()`. */
function staticImports(file: string): string[] {
    const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const found: string[] = [];
    const pattern = /^\s*(import|export)\s+(?!type\s)(?:[^;]*?\sfrom\s+)?["']([^"']+)["']/gm;
    for (const match of source.matchAll(pattern)) {
        const spec = match[2];
        const base = spec.startsWith("@/") ? join(SRC, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(file), spec) : null;
        const resolved = base ? fileFor(base) : null;
        if (resolved) found.push(resolved);
    }
    return found;
}

function eagerGraph(): Map<string, string | null> {
    const parent = new Map<string, string | null>();
    const queue = ENTRIES.map((entry) => join(SRC, entry));
    for (const entry of queue) parent.set(entry, null);
    while (queue.length) {
        const file = queue.shift()!;
        for (const next of staticImports(file)) {
            if (parent.has(next)) continue;
            parent.set(next, file);
            queue.push(next);
        }
    }
    return parent;
}

function chainTo(graph: Map<string, string | null>, file: string): string {
    const chain: string[] = [];
    for (let at: string | null | undefined = file; at; at = graph.get(at)) chain.unshift(at.slice(SRC.length + 1).replace(/\\/g, "/"));
    return chain.join(" -> ");
}

describe("the shell's first load", () => {
    const graph = eagerGraph();

    it("walks the real graph", () => {
        // A walk that found nothing would pass every check below.
        expect(graph.size).toBeGreaterThan(100);
        expect(graph.has(join(SRC, "components/polar/polar-state.tsx"))).toBe(true);
    });

    it.each(LAZY)("never imports %s statically", (lazy) => {
        const file = join(SRC, lazy);
        expect(existsSync(file)).toBe(true);
        expect(graph.has(file) ? chainTo(graph, file) : null).toBeNull();
    });

    it("loads Polar's chat when the panel opens", () => {
        const state = readFileSync(join(SRC, "components/polar/polar-state.tsx"), "utf8");
        expect(state).toMatch(/import\("\.\/polar-panel"\)/);
    });
});
