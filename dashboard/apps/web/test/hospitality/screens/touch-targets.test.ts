/**
 * BUG-0114, revised. Hospitality screens run on touch POS terminals, and on a desk
 * with a mouse like every other Polaris app. The standard view keeps Polaris's own
 * density; touch mode (automatic on any screen with touch points, so a touch PC
 * whose browser reports a mouse still gets it) floors every target at 44 px, and
 * the basic view at 56 px. The page-level floor reaches the design system's 32 px
 * fields and the dialog close, portals included.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TOUCH, TOUCH_PAGE } from "@polaris-app/hospitality/src/screens/touch";

const app = path.resolve(__dirname, "../../../../hospitality");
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

describe("hospitality touch targets", () => {
    it("draws the standard view at Polaris density and floors targets only for touch or the basic view", () => {
        const classes = TOUCH.split(" ");
        expect(classes).not.toContain("min-h-11");
        expect(classes).toEqual(
            expect.arrayContaining([
                "[html[data-hosp-touch=on]_&]:min-h-11",
                "[html[data-hosp-touch=on]_&]:min-w-11",
                "[html[data-hosp-view=basic]_body_&]:min-h-14",
                "[html[data-hosp-view=basic]_body_&]:min-w-14"
            ])
        );
        // The dashboard page's screens are Polaris' rail entries (BUG-0190): its frame draws no strip of its own.
        expect(fs.readFileSync(path.join(app, "src/screens/frame.tsx"), "utf8")).not.toContain("<nav");
    });

    it("lifts fields and the dialog close on every hospitality page in touch mode and the basic view", () => {
        expect(TOUCH_PAGE).toContain("[html[data-hosp-touch=on]:has(&)_:is(input.h-8,textarea,button[role=combobox],button.h-8,button[aria-haspopup])]:min-h-11");
        expect(TOUCH_PAGE).toContain("[html[data-hosp-touch=on]:has(&)_[role=dialog]>button.absolute]:size-11");
        expect(TOUCH_PAGE).toContain("[html[data-hosp-view=basic]:has(&)_body_:is(input.h-8,textarea,button[role=combobox],button.h-8,button[aria-haspopup])]:min-h-14");
        expect(TOUCH_PAGE).not.toContain("[body:has(&)_:is(input.h-8");
        // The dashboard page draws through TabFrame, which carries it; a linked device carries it itself.
        for (const page of ["src/screens/frame.tsx", "src/screens/device-screens.tsx"])
            expect(fs.readFileSync(path.join(app, page), "utf8")).toContain("TOUCH_PAGE}");
        expect(fs.readFileSync(path.join(app, "src/routes/hospitality/[[...path]]/page.tsx"), "utf8")).toContain("<TabFrame");
    });

    it("never scrolls the window: one frame, one pane, overscroll contained", () => {
        // Before: every tab scrolled the whole dashboard page (tabs included) and the
        // kitchen/reservations scrolled the document on a linked device.
        const frame = fs.readFileSync(path.join(app, "src/screens/frame.tsx"), "utf8");
        expect(frame).toContain("PAGE_BLEED");
        expect(frame).toContain("h-dvh");
        expect(frame).toContain("min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain");
        expect(fs.readFileSync(path.join(app, "src/screens/device-screens.tsx"), "utf8")).toContain("<WorkArea");
        expect(fs.readFileSync(path.join(app, "src/screens/service-screen.tsx"), "utf8")).not.toContain("100dvh");
        expect(fs.readFileSync(path.join(app, "src/screens/paid-checks.tsx"), "utf8")).not.toContain("max-h-96");
        expect(TOUCH_PAGE).toContain("[html:has(&)]:overscroll-none");
        expect(TOUCH_PAGE).toContain("[&_*]:overscroll-contain");
    });

    it("never edits a category by double-click alone", () => {
        const menu = fs.readFileSync(path.join(app, "src/screens/menu-screen.tsx"), "utf8");
        expect(menu).toContain("onDoubleClick={props.onEdit}");
        expect(menu).toContain("props.active && props.onEdit ?");
    });

    it("BUG-0117: never squeezes a name field or the cash button to a sliver on a phone", () => {
        // Rendered at 360 px: the name beside fixed-width fields shrank to 32 px and
        // "Efectivo" to "Efe..." beside the handed field. They wrap or keep their width.
        for (const file of ["src/screens/managers-panel.tsx", "src/screens/printer-form.tsx"])
            expect(fs.readFileSync(path.join(app, file), "utf8")).toContain('className="flex min-w-48 flex-1 basis-48 flex-col gap-1 text-sm"');
        // The pay methods are tiles in a two-column grid that truncate with the full name in
        // the title, and Charge takes the whole width, so "Efectivo" never shares a row with a field.
        const till = flat(fs.readFileSync(path.join(app, "src/screens/till-screen.tsx"), "utf8"));
        expect(till).toContain('className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3" role="group" aria-label={t("pay.methodLabel")} data-pay-methods');
        expect(till).toContain('<span className="w-full min-w-0 truncate" title={tile.label}>{tile.label}</span>');
        expect(till).toContain('<Button className={cn(TOUCH_TALL, "w-full text-base font-semibold")} data-primary-action data-pay-charge');
    });

    it("toggles a venue setting from its whole row, not only the 36x20 switch", () => {
        // The switch sits inside a full-width <label>, 56 px tall in touch mode and
        // the basic view (TOUCH_TALL): a tap on the text flips it (rendered and
        // tapped in headless Chromium). On a desk the row keeps Polaris's density.
        for (const file of ["src/screens/venue-settings.tsx", "src/screens/payment-settings.tsx"]) {
            const venue = fs.readFileSync(path.join(app, file), "utf8");
            const rows = venue.match(/<label className=\{`flex min-h-8 items-center justify-between gap-3 text-sm \$\{TOUCH_TALL\}`\}>[\s\S]*?<\/label>/g) ?? [];
            expect(rows.length).toBe((venue.match(/<Switch /g) ?? []).length);
            for (const row of rows) expect(row).toContain("<Switch ");
        }
    });

    it("gives every button of the tenders editor the touch size, and the refund tip switch a full row", () => {
        const editor = fs.readFileSync(path.join(app, "src/screens/payment-settings.tsx"), "utf8");
        // Up to the className: every button here names it before any arrow function.
        const buttons = editor.match(/<Button\b[^>]*?className=\{[^}]*\}/g) ?? [];
        expect(buttons.length).toBe((editor.match(/<Button\b/g) ?? []).length);
        expect(buttons.length).toBeGreaterThanOrEqual(4);
        for (const button of buttons) expect(button).toMatch(/className=\{cn\([^)]*TOUCH\)\}/);
        const refund = flat(fs.readFileSync(path.join(app, "src/screens/paid-checks.tsx"), "utf8"));
        expect(refund).toMatch(/<label className=\{`flex min-h-8 min-w-0 items-center justify-between gap-3 text-sm \$\{TOUCH_ROW\}`\}>\s*<span className="min-w-0 truncate">\{t\("refund\.tipBack"/);
    });

    it("BUG-0118: a long dialog title stops before the close button", () => {
        expect(TOUCH_PAGE).toContain("[html[data-hosp-touch=on]:has(&)_[role=dialog]_h2]:pe-9");
        expect(TOUCH_PAGE).toContain("[html[data-hosp-view=basic]:has(&)_body_[role=dialog]_h2]:pe-12");
    });

    it("BUG-0179: the basic view's search, category chips, refund lines and dialog close reach 56 px", () => {
        expect(TOUCH_PAGE).toContain("[html[data-hosp-view=basic]:has(&)_body_[role=dialog]>button.absolute]:size-14");
        expect(TOUCH_PAGE).toContain("[html[data-hosp-view=basic]:has(&)_body_[data-hosp-tap]]:min-h-14");
        expect(TOUCH_PAGE.split(" ").filter((c) => c.includes("data-hosp-tap"))).toEqual(["[html[data-hosp-view=basic]:has(&)_body_[data-hosp-tap]]:min-h-14"]);
        for (const file of ["product-search.tsx", "menu-screen.tsx", "paid-checks.tsx", "till-screen.tsx", "reservations-screen.tsx"])
            expect(fs.readFileSync(path.join(app, "src/screens", file), "utf8")).toContain("data-hosp-tap");
    });

    it("BUG-0181: table headings use the muted gray, not Polaris's subtle one", () => {
        expect(TOUCH_PAGE).toContain("[&_thead_th]:text-muted-foreground");
    });
});
