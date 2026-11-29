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
        for (const page of ["src/routes/hospitality/[[...path]]/page.tsx", "src/screens/device-screens.tsx"])
            expect(fs.readFileSync(path.join(app, page), "utf8")).toContain("TOUCH_PAGE}");
    });

    it("never edits a category by double-click alone", () => {
        const menu = fs.readFileSync(path.join(app, "src/screens/menu-screen.tsx"), "utf8");
        expect(menu).toContain("onDoubleClick={props.onEdit}");
        expect(menu).toContain("props.active && props.onEdit ?");
    });
});
