/**
 * The addresses error reports are posted to end in a slash, and an SDK running on a
 * server follows no redirect: one there and every report is lost without a word.
 */

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config.mjs";

const { pathToRegexp } = createRequire(import.meta.url)("next/dist/compiled/path-to-regexp") as {
    pathToRegexp: (source: string, keys?: unknown[], options?: object) => RegExp;
};

/** Matched the way Next matches a redirect's source. */
async function redirected(path: string): Promise<boolean> {
    const rules = (await nextConfig.redirects?.()) ?? [];
    return rules.some(
        ({ source, has }) =>
            !has && pathToRegexp(source, [], { strict: true, sensitive: false }).test(path)
    );
}

describe("an address ending in a slash", () => {
    it.each(["/api/telemetry/api/7/envelope/", "/api/telemetry/api/7/store/"])(
        "takes a report as it is at %s",
        async (path) => expect(await redirected(path)).toBe(false)
    );

    it("still loses the slash everywhere else", async () => {
        expect(await redirected("/telemetry/issues/")).toBe(true);
        expect(await redirected("/api/telemetry/projects/")).toBe(true);
        expect(await redirected("/api/agents/preview/x/")).toBe(false);
    });
});
