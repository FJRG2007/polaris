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
const browse = fs.readFileSync(path.resolve(__dirname, "../../../../hospitality/src/screens/pda-browse.tsx"), "utf8");

describe("hospitality order screen layout", () => {
    it("hides the floor at every width while a table is open", () => {
        expect(source).toContain('table || paidPickup ? "hidden" : "flex"');
        expect(source).not.toContain('"hidden md:flex"');
    });

    it("puts the categories down the left, the menu in the middle and the check on the right from lg", () => {
        expect(source).toContain("lg:[grid-template-areas:'top_top_top'_'rail_chips_lines'_'rail_menu_lines'_'rail_menu_foot']");
        for (const area of ["chips", "menu", "lines", "foot", "top"]) expect(source).toContain(`lg:[grid-area:${area}]`);
        expect(browse).toContain("lg:[grid-area:rail]");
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

    // BUG-0123: on a 360x740 phone the menu was 144 px tall under the check, and
    // a button that appeared or vanished with new items moved it under the finger.
    it("gives a phone the menu or the check at full height, one at a time", () => {
        expect(source).toContain('viewLines && "max-sm:hidden"');
        expect(source).toContain('viewLines ? "max-sm:min-h-0 max-sm:flex-1" : "max-sm:hidden"');
        expect(source).toContain('t("order.showLines", { count: shown.length + drafts.length + queuedDrafts.length })');
    });

    it("never resizes the menu when an item is added", () => {
        expect(source).not.toContain("max-h-[30%]");
        expect(source).toContain("{held !== null ? (");
        expect(source).toContain("disabled={sending || drafts.length > 0}");
        expect(source).not.toContain("props.takeaway && drafts.length > 0 ?");
    });

    it("shows one filled action: Send while there are new items, Pay once there are none", () => {
        expect(source).toContain("props.order && drafts.length === 0 ? (");
        expect(source).toContain("props.order && nothingToSend ? null : (");
    });
});
