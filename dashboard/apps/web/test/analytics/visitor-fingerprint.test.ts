/**
 * The visitor id and Polaris sign-in read the browser with one module. The copy the
 * tracker loads must be the very same file, and the module must expose what both use.
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const source = new URL("../../src/lib/session-risk/fingerprint-collectors.cjs", import.meta.url);
const served = new URL("../../public/polaris-fingerprint.js", import.meta.url);

describe("shared fingerprint collectors", () => {
    it("is served byte for byte as written (run scripts/sync-fingerprint.mjs after editing)", () => {
        expect(readFileSync(served, "utf8")).toBe(readFileSync(source, "utf8"));
    });

    it("exposes every collector auth and the tracker use", () => {
        const collectors = createRequire(import.meta.url)("../../src/lib/session-risk/fingerprint-collectors.cjs");
        for (const name of ["digest", "canvasPart", "webglPart", "fontsPart", "hintsPart", "screenPart", "timezonePart", "collectVisitor", "secure"]) {
            expect(typeof collectors[name]).toBe("function");
        }
        expect(collectors.FONTS.length).toBeGreaterThan(5);
    });

    it("gives no visitor outside a secure browser context", async () => {
        const collectors = createRequire(import.meta.url)("../../src/lib/session-risk/fingerprint-collectors.cjs");
        expect(await collectors.collectVisitor()).toBeNull();
    });
});
