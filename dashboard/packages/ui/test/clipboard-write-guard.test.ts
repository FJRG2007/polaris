/**
 * Every copy goes through `copyText`/`writeClipboardText` (`src/lib/clipboard.ts`).
 * A direct `navigator.clipboard.writeText` breaks on an iPhone when the value is
 * fetched first, and on a plain-http address where the API does not exist, and
 * its button then says "Copied" for a copy that never happened.
 */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(__dirname, "../../..");
const scanned = ["apps", "packages"];
const direct = /navigator\.clipboard\??\s*\??\.writeText\b/;

/** Each entry says why that file may write to the clipboard itself. */
const allowed: Record<string, string> = {
    "packages/ui/src/lib/clipboard.ts": "The shared helper: the one place the write is made.",
    "packages/diagrams/src/editor/clipboard.ts":
        "Writes the diagram's rich clipboard format with its own execCommand fallback.",
    "apps/remote-desktops/src/screens/engines.ts":
        "Background sync of the remote machine's clipboard; no tap and no button to report to."
};

const skipped = new Set(["node_modules", "dist", ".next", ".output", ".wxt", "test", "tests", "__tests__"]);

function sources(dir: string, found: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (skipped.has(entry.name)) continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) sources(path, found);
        else if (/\.(tsx?|jsx?|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) found.push(path);
    }
    return found;
}

describe("clipboard writes", () => {
    it("go through the shared helper", () => {
        const offenders = scanned
            .flatMap((dir) => sources(join(root, dir)))
            .map((path) => relative(root, path).replace(/\\/g, "/"))
            // The browser extension runs in its own context with its own clipboard rules.
            .filter((path) => !path.startsWith("apps/extension/"))
            .filter((path) => !(path in allowed))
            .filter((path) => direct.test(readFileSync(join(root, path), "utf8")));
        expect(offenders).toEqual([]);
    });

    it("keeps the allowlist honest", () => {
        const stale = Object.keys(allowed).filter(
            (path) => !direct.test(readFileSync(join(root, path), "utf8"))
        );
        expect(stale).toEqual([]);
    });
});
