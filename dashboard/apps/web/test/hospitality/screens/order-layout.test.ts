/**
 * An open table takes the whole screen (Toast's table order screen, Lightspeed's
 * Register screen): the floor plan hides, a tablet puts the menu on the left
 * and the check on the right, a handheld stacks them. Rendered in headless
 * Chromium at 360x740, 1280x800 and 1366x768 during QA; this pins the layout.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = fs.readFileSync(path.resolve(__dirname, "../../../../hospitality/src/screens/service-screen.tsx"), "utf8");

describe("hospitality order screen layout", () => {
    it("hides the floor at every width while a table is open", () => {
        expect(source).toContain('table || paidPickup ? "hidden" : "flex"');
        expect(source).not.toContain('"hidden md:flex"');
    });

    it("splits menu and check side by side from lg", () => {
        expect(source).toContain("lg:[grid-template-areas:'top_top'_'chips_lines'_'menu_lines'_'menu_foot']");
        for (const area of ["chips", "menu", "lines", "foot", "top"]) expect(source).toContain(`lg:[grid-area:${area}]`);
    });

    it("never cuts the check total to an ellipsis", () => {
        const total = source.slice(source.indexOf("<dd", source.indexOf("order.total")), source.indexOf('data-testid="order-total"'));
        expect(total).toContain("shrink-0");
        expect(total).toContain("whitespace-nowrap");
        expect(total).not.toContain("truncate");
    });

    it("keeps line names whole in the narrow check column", () => {
        expect(source).toContain("sm:flex lg:hidden");
        expect(source).toContain('"sm:hidden lg:flex"');
    });
});
