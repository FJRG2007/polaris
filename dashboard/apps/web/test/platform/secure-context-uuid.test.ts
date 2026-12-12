/**
 * No code that can reach a browser calls `crypto.randomUUID` itself.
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
 */

import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";

const DASHBOARD = fileURLToPath(new URL("../../../../", import.meta.url));

/** The one file allowed to call it: the helper itself. */
const HELPER = "packages/core/src/random-uuid.ts";

const SKIPPED_APPS = new Set(["extension"]);
/** Packages that only ever run in Node or Electron's main process. */
const SERVER_PACKAGES = new Set(["agent-core", "ai-provider", "auth", "cli", "deploy", "sdk"]);

const DIRECT_CALL = /\bcrypto\s*\.\s*randomUUID\s*(\(|\?\.\s*\()/;
const SOURCE = /\.(ts|tsx|mts|js|mjs|jsx)$/;
const TEST = /(\.test\.|\.spec\.|[\\/](test|tests|__tests__)[\\/])/;

function roots(): string[] {
    const apps = readdirSync(join(DASHBOARD, "apps"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !SKIPPED_APPS.has(entry.name))
        .map((entry) => join("apps", entry.name, "src"));
    const packages = readdirSync(join(DASHBOARD, "packages"), { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !SERVER_PACKAGES.has(entry.name))
        .map((entry) => join("packages", entry.name, "src"));
    return [...apps, ...packages];
}

function sourceFiles(root: string): string[] {
    let entries: string[];
    try {
        entries = readdirSync(join(DASHBOARD, root), { recursive: true, encoding: "utf8" });
    } catch {
        return [];
    }
    return entries
        .filter(
            (path) =>
                SOURCE.test(path) &&
                !TEST.test(path) &&
                !path.split(/[\\/]/).includes("node_modules")
        )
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
