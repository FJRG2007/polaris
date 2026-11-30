/**
 * No code that can reach a browser calls `crypto.randomUUID` or
 * `navigator.clipboard.writeText` itself.
 *
 * It exists only in a secure context, and Polaris is routinely opened over plain
 * http on a LAN address, where the call throws `crypto.randomUUID is not a
 * function` and the page shows an application error. `randomUuid` from
 * @polaris/core uses it when present and `crypto.getRandomValues` otherwise.
 *
 * Every app's source and the packages bundled into the dashboard are scanned,
 * server files included: which file ends up in a client bundle is decided by
 * its importers, not by the file, and the helper costs nothing on the server.
 * The browser extension is left out - its pages are always a secure context.
 *
 * `navigator.clipboard` is missing on the same pages, so a copy button that
 * calls it straight fails there without a word. Copies go through `copyText`
 * (`@polaris/ui/clipboard`, or `@/lib/context-menu/editing` in the dashboard),
 * which falls back to a hidden text area and tells its caller when the copy
 * was refused, so the screen can say so.
 */

import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";

const DASHBOARD = fileURLToPath(new URL("../../../../", import.meta.url));

/** The one file allowed to call it: the helper itself. */
const HELPER = "packages/core/src/random-uuid.ts";

const SKIPPED_APPS = new Set(["extension"]);
const PACKAGES = ["core", "ui", "pptx", "genoffice-slides"];

const DIRECT_CALL = /\bcrypto\s*\.\s*randomUUID\s*(\(|\?\.\s*\()/;
const SOURCE = /\.(ts|tsx|mts|js|mjs|jsx)$/;
const TEST = /(\.test\.|\.spec\.|[\\/](test|tests|__tests__)[\\/])/;

function roots(packages: readonly string[] = PACKAGES): string[] {
    const apps = readdirSync(join(DASHBOARD, "apps"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !SKIPPED_APPS.has(entry.name))
        .map((entry) => join("apps", entry.name, "src"));
    return [...apps, ...packages.map((name) => join("packages", name, "src"))];
}

function sourceFiles(root: string): string[] {
    let entries: string[];
    try {
        entries = readdirSync(join(DASHBOARD, root), { recursive: true, encoding: "utf8" });
    } catch {
        return [];
    }
    return entries
        .filter((path) => SOURCE.test(path) && !TEST.test(path) && !path.split(/[\\/]/).includes("node_modules"))
        .map((path) => join(root, path));
}

describe("crypto.randomUUID", () => {
    it("is called only through randomUuid", () => {
        const scanned = roots().flatMap(sourceFiles);
        expect(scanned.length).toBeGreaterThan(1000);
        const offenders = scanned
            .map((path) => relative(DASHBOARD, join(DASHBOARD, path)).replace(/\\/g, "/"))
            .filter((path) => path !== HELPER)
            .filter((path) => DIRECT_CALL.test(readFileSync(join(DASHBOARD, path), "utf8")));
        expect(offenders, "call randomUuid from @polaris/core instead").toEqual([]);
    });

    it("guards against the call it is looking for", () => {
        expect(DIRECT_CALL.test("const id = crypto.randomUUID();")).toBe(true);
        expect(DIRECT_CALL.test("globalThis.crypto.randomUUID()")).toBe(true);
        expect(DIRECT_CALL.test("crypto.randomUUID?.()")).toBe(true);
        expect(DIRECT_CALL.test("/** Not `crypto.randomUUID`, which http lacks. */")).toBe(false);
    });
});

/** The clipboard helper, and the diagram editor's own copy chain (clipboard
 *  API, the copy event, then `execCommand`), which already survives plain http. */
const CLIPBOARD_HELPERS = new Set(["packages/ui/src/lib/clipboard.ts", "packages/diagrams/src/editor/clipboard.ts"]);
const CLIPBOARD_PACKAGES = [...PACKAGES, "diagrams", "genoffice-docs", "genoffice-markdown"];
const DIRECT_WRITE = /\bnavigator\s*\??\.\s*clipboard\s*\??\.\s*writeText\s*\(/;

describe("navigator.clipboard.writeText", () => {
    it("is called only through copyText", () => {
        const scanned = roots(CLIPBOARD_PACKAGES).flatMap(sourceFiles);
        expect(scanned.length).toBeGreaterThan(1000);
        const offenders = scanned
            .map((path) => relative(DASHBOARD, join(DASHBOARD, path)).replace(/\\/g, "/"))
            .filter((path) => !CLIPBOARD_HELPERS.has(path))
            .filter((path) => DIRECT_WRITE.test(readFileSync(join(DASHBOARD, path), "utf8")));
        expect(offenders, "call copyText instead, and say when it returns false").toEqual([]);
    });

    it("guards against the call it is looking for", () => {
        expect(DIRECT_WRITE.test("await navigator.clipboard.writeText(value);")).toBe(true);
        expect(DIRECT_WRITE.test("void navigator.clipboard?.writeText(value)")).toBe(true);
        expect(DIRECT_WRITE.test("void navigator.clipboard\n    .writeText(value)")).toBe(true);
        expect(DIRECT_WRITE.test("/** Not `navigator.clipboard`, which http lacks. */")).toBe(false);
        expect(DIRECT_WRITE.test("await copyText(value);")).toBe(false);
    });
});
