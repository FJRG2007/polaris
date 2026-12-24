/**
 * The toast stack sat in the top corner of the window, over the top bar: the
 * guided-tour offer, which stays until it is closed, covered the bell and the
 * account menu for as long as it was up.
 *
 * The stack now starts at --toast-top, which a page with the top bar moves to
 * just under it. Pages without one (embeds, device screens) keep the corner.
 */

import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const source = (path: string) => readFile(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("the toast stack", () => {
    it("starts under the top bar when the page has one", async () => {
        const tokens = (await source("../../../../packages/ui/src/styles/tokens.css")).replace(/\s+/g, " ");
        expect(tokens).toContain("--toast-top: calc(1rem + var(--window-controls-height) + var(--safe-top));");
        expect(tokens).toContain(
            ":root:has(.app-titlebar) { --toast-top: calc(0.5rem + var(--connection-banner-height) + var(--header-safe-top) + var(--header-height)); }"
        );
    });

    it("is placed by that variable rather than a corner of its own", async () => {
        const toast = await source("../../../../packages/ui/src/components/toast.tsx");
        expect(toast).toContain("top-[var(--toast-top)]");
    });
});
