/**
 * An open table takes the whole screen (Toast's table order screen, Lightspeed's
 * Register screen): the floor plan hides, a tablet puts the menu on the left
 * and the check on the right, a handheld stacks them. Rendered in headless
 * Chromium at 360x740, 1280x800 and 1366x768 during QA; this pins the layout.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Compared with line breaks and indentation collapsed, so wrapping a long line to
// the formatter's printWidth does not read as a layout change.
const flat = (code: string) =>
    code
        .replace(/\s+/g, " ")
        .replace(/([([]) /g, "$1")
        .replace(/ ([)\]])/g, "$1")
        .replace(/(["}]) >/g, "$1>")
        .replace(/> \{/g, ">{")
        .replace(/\} </g, "}<");
const source = flat(
    fs.readFileSync(
        path.resolve(__dirname, "../../../../hospitality/src/screens/service-screen.tsx"),
        "utf8"
    )
);
const browse = fs.readFileSync(
    path.resolve(__dirname, "../../../../hospitality/src/screens/pda-browse.tsx"),
    "utf8"
);
const actionBar = fs.readFileSync(
    path.resolve(__dirname, "../../../../hospitality/src/screens/order-action-bar.tsx"),
    "utf8"
);

describe("hospitality order screen layout", () => {
    it("hides the floor at every width while a table is open", () => {
        expect(source).toContain('table || paidPickup ? "hidden" : "flex"');
        expect(source).not.toContain('"hidden md:flex"');
    });

    it("puts the categories down the left, the menu in the middle, the check on the right and the action bar across the foot from lg", () => {
        expect(source).toContain(
            "lg:[grid-template-areas:'top_top_top'_'rail_chips_lines'_'rail_menu_lines'_'rail_menu_foot'_'bar_bar_bar']"
        );
        for (const area of ["chips", "menu", "lines", "foot", "top", "bar"])
            expect(source).toContain(`lg:[grid-area:${area}]`);
        expect(browse).toContain("lg:[grid-area:rail]");
    });

    it("never cuts the check total to an ellipsis", () => {
        const total = source.slice(
            source.indexOf("<dd", source.indexOf('title={t("order.total")}>{t("order.total")}')),
            source.indexOf('data-testid="order-total"')
        );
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
    it("gives a phone the table, the menu or the check at full height, one at a time, under three tabs", () => {
        expect(source).toContain('offMenu && "max-sm:hidden"');
        expect(source).toContain('viewLines ? "max-sm:min-h-0 max-sm:flex-1" : "max-sm:hidden"');
        expect(source).toContain(
            "<PdaTabs pane={pane} onPane={setPane} count={shown.length + drafts.length + queuedDrafts.length}"
        );
        expect(browse).toContain('role="tablist"');
    });

    it("never resizes the menu when an item is added", () => {
        expect(source).not.toContain("max-h-[30%]");
        expect(source).toContain("...(held !== null ? [");
        expect(source).toContain("disabled: sending || drafts.length > 0");
        expect(source).not.toContain("props.takeaway && drafts.length > 0 ?");
    });

    it("keeps Send and Charge in place, filled by turn: Send while there are new items, Charge once there are none", () => {
        expect(source).not.toContain("props.order && drafts.length === 0 ? [");
        expect(source).toMatch(/\{ id: "charge", [^\n]*filled: nothingToSend/);
        expect(source).toMatch(/\{ id: "send", [^\n]*filled: !nothingToSend/);
    });

    it("keeps the total in the header whatever is open below", () => {
        const head = source.slice(
            source.indexOf("data-table-badge"),
            source.indexOf('data-testid="order-total-head"')
        );
        expect(head).toContain("whitespace-nowrap");
        expect(head).not.toContain('truncate" data-testid');
    });

    // The bar: secondary actions scroll sideways rather than clip, the main one stays pinned at the thumb.
    it("scrolls the action bar sideways and pins Send or Charge at its end", () => {
        expect(actionBar).toContain("overflow-x-auto");
        expect(actionBar).toContain("line-clamp-2");
        expect(actionBar).toMatch(/shrink-0 items-stretch gap-2 border-s/);
        expect(actionBar).toContain("aria-disabled");
    });

    // A phone at 360-430 px: a label cut by the edge with nothing saying the row moves read as broken.
    it("fades the scrolling actions, never truncates a label, and clears the home indicator", () => {
        expect(actionBar).toContain('<ScrollRow as="ul"');
        expect(actionBar).toContain("env(safe-area-inset-bottom)");
        const label = actionBar.slice(actionBar.indexOf("<Icon"), actionBar.indexOf("</button>"));
        expect(label).not.toContain("truncate");
        expect(source).toContain("cn(BAR_BUTTON");
    });

    it("draws a disabled action greyed, never in its danger color", () => {
        expect(actionBar).toContain("action.danger && !action.disabled");
    });

    it("keeps one rule under the header and none under the phone tabs or the search", () => {
        const tabs = browse.slice(browse.indexOf("data-pda-tabs"), browse.indexOf("{PANES.map"));
        expect(tabs).not.toContain("border-b");
        expect(source).toContain("max-sm:border-b-0 lg:[grid-area:chips]");
    });

    it("centers an empty menu with the shared empty state", () => {
        // The menu's own empty state, not the floor's, which shares the file.
        const at = source.indexOf('title={t("menu.empty")}');
        const empty = source.slice(source.lastIndexOf("<div", at), at);
        expect(empty).toContain("items-center justify-center");
        expect(empty).toContain("<EmptyState");
    });
});
