/**
 * BUG-0114. Touch-first: hospitality screens run on touch POS terminals whose mouse is
 * rarely used, so a target is 44 px with any pointer (56 px on a touch screen),
 * and the page-level floor reaches the design system's 32 px fields and the
 * dialog close, portals included. Rendered in headless Chromium during QA; this
 * pins the classes so the floor cannot quietly go back to coarse-pointer only.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TOUCH, TOUCH_PAGE } from "@polaris-app/hospitality/src/screens/touch";

const app = path.resolve(__dirname, "../../../../hospitality");

describe("hospitality touch targets", () => {
    it("keeps 44 px with a mouse or pen, not only on a coarse pointer", () => {
        expect(TOUCH.split(" ")).toEqual(expect.arrayContaining(["min-h-11", "min-w-11"]));
    });

    it("lifts fields and the dialog close on every hospitality page", () => {
        expect(TOUCH_PAGE).toContain("[body:has(&)_:is(input.h-8,textarea,button[role=combobox],button.h-8,button[aria-haspopup])]:min-h-11");
        expect(TOUCH_PAGE).toContain("[body:has(&)_[role=dialog]>button.absolute]:size-11");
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
        for (const file of ["src/screens/managers-panel.tsx", "src/screens/printers-panel.tsx"])
            expect(fs.readFileSync(path.join(app, file), "utf8")).toContain('className="flex min-w-48 flex-1 basis-48 flex-col gap-1 text-sm"');
        expect(fs.readFileSync(path.join(app, "src/screens/till-screen.tsx"), "utf8")).toContain('className={cn(TOUCH, "shrink-0")} disabled={pending || typed === null || typed < cashTotal}');
    });

    it("toggles a venue setting from its whole row, not only the 36x20 switch", () => {
        // The switch sits inside a full-width <label> at least 56 px tall: a tap on
        // the text flips it (rendered and tapped in headless Chromium).
        for (const file of ["src/screens/venue-settings.tsx", "src/screens/payment-settings.tsx"]) {
            const venue = fs.readFileSync(path.join(app, file), "utf8");
            const rows = venue.match(/<label className="flex min-h-14 items-center justify-between gap-3 text-sm">[\s\S]*?<\/label>/g) ?? [];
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
        const refund = fs.readFileSync(path.join(app, "src/screens/paid-checks.tsx"), "utf8");
        expect(refund).toMatch(/<label className="flex min-h-11 min-w-0 items-center justify-between gap-3 text-sm">\s*<span className="min-w-0 truncate">\{t\("refund\.tipBack"/);
    });

    it("BUG-0118: a long dialog title stops before the close button", () => {
        expect(TOUCH_PAGE).toContain("[body:has(&)_[role=dialog]_h2]:pe-9");
    });
});
