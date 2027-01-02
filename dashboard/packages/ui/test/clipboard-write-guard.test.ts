/**
 * Every copy goes through `copyText`/`writeClipboardText` (`src/lib/clipboard.ts`).
 * A direct `navigator.clipboard.writeText` breaks on an iPhone when the value is
 * fetched first, and on a plain-http address where the API does not exist, and
 * its button then says "Copied" for a copy that never happened. A hand-rolled
 * `execCommand("copy")` fails the same way inside a dialog, whose focus trap
 * takes the selection away from it (BUG-0345).
 */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(__dirname, "../../..");
const scanned = ["apps", "packages"];

/** A write to the clipboard made directly: the API, an alias of it, or the copy command. */
const direct = [
    /navigator\.clipboard\??\s*\??\.write(Text)?\b/,
    /\bclipboard\??\.write(Text)?\s*\(/,
    /execCommand\(\s*["'`]copy["'`]/
];

/** Each entry says why that file may write to the clipboard itself. */
const allowed: Record<string, string> = {
    "packages/ui/src/lib/clipboard.ts": "The shared helper: the one place the write is made.",
    "packages/diagrams/src/editor/clipboard.ts":
        "Writes the diagram's rich clipboard format with its own execCommand fallback.",
    "apps/remote-desktops/src/screens/engines.ts":
        "Background sync of the remote machine's clipboard; no tap and no button to report to.",
    "apps/web/src/components/image-actions.tsx":
        "Copies an image as PNG; the shared helper writes text only.",
    "apps/web/src/components/polar/workbench/file-view.tsx":
        "Copies an image as PNG; the shared helper writes text only.",
    "apps/vscode/src/chat/chat.ts": "The editor's own clipboard, from the extension's host.",
    "apps/vscode/src/context/sources.ts":
        "Reads the terminal's selection through the editor's clipboard and puts back what was there.",
    "apps/web/src/lib/context-menu/editing.ts":
        "Copies an image as PNG from the right-click menu; text goes through the shared helper."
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

function writesDirectly(path: string): boolean {
    const text = readFileSync(join(root, path), "utf8");
    return direct.some((pattern) => pattern.test(text));
}

describe("clipboard writes", () => {
    it("go through the shared helper", () => {
        const offenders = scanned
            .flatMap((dir) => sources(join(root, dir)))
            .map((path) => relative(root, path).replace(/\\/g, "/"))
            // The browser extension runs in its own context with its own clipboard rules.
            .filter((path) => !path.startsWith("apps/extension/"))
            .filter((path) => !(path in allowed))
            .filter(writesDirectly);
        expect(offenders).toEqual([]);
        // It reads every source file in the repository: a busy runner took more
        // than the default 5 s and failed a publish on it.
    }, 60_000);

    it("keeps the allowlist honest", () => {
        const stale = Object.keys(allowed).filter((path) => !writesDirectly(path));
        expect(stale).toEqual([]);
    });
});
