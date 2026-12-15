/**
 * What every response says about itself, and the build output that must not ship.
 *
 * Read from the config source rather than a running server: the values are
 * literals there, and a change to them is what this exists to catch.
 */

import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = readFileSync(
    fileURLToPath(new URL("../../next.config.mjs", import.meta.url)),
    "utf8"
);

describe("the response headers", () => {
    it("does not name the framework", () => {
        expect(config).toMatch(/poweredByHeader:\s*false/);
    });

    it("stops a browser from sniffing a response into another type", () => {
        expect(config).toMatch(/key: "X-Content-Type-Options", value: "nosniff"/);
    });

    it("keeps responses out of search engines and the referrer short", () => {
        expect(config).toContain("noindex, nofollow, noarchive");
        expect(config).toContain("strict-origin-when-cross-origin");
    });

    it("ships no source maps to the browser", () => {
        expect(config).not.toMatch(/productionBrowserSourceMaps:\s*true/);
    });
});
