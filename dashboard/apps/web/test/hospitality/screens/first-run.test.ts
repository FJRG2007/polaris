/**
 * The first run, walked as the bar owner and a first-time waiter: nothing on
 * the way from an empty install to a paid check is a disabled button with no
 * reason or a dead end. Square opens a setup guide on first sign-in and asks to
 * start the cash drawer on Charge (square.com/help/us/en/article/5152); this
 * pins the same shape here.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const screens = path.resolve(__dirname, "../../../../hospitality/src/screens");
const read = (file: string) => fs.readFileSync(path.join(screens, file), "utf8");

describe("hospitality first run", () => {
    it("starts the venue from the screen it is missing on, with or without the sample", () => {
        const states = read("states.tsx");
        expect(states).toContain("if (manager && onReady) return <SetupStart onReady={onReady} />;");
        expect(states).toContain("seedSampleAction({ country: detected, empty })");
        expect(states).toContain('t("setup.empty")');
        expect(read("service-screen.tsx")).toContain("<NoVenue manager={manager} onReady={load} />");
        expect(read("till-screen.tsx")).toContain("<NoVenue manager={manager} onReady={load} />");
        expect(read("menu-screen.tsx")).toContain("<SetupStart onReady={load} />");
    });

    it("never leaves New product disabled: with no category it opens the category first", () => {
        const menu = read("menu-screen.tsx");
        expect(menu).not.toContain("disabled={!menu.categories.length}");
        expect(menu.replace(/\s+/g, " ")).toContain('menu.categories.length ? setEditing("new") : setEditingCategory("new")');
        expect(menu).toContain('t("menu.noCategories")');
        // The empty states carry the button that fills them.
        expect(menu).toMatch(/<Upload aria-hidden \/> \{t\("menu\.import"\)\}\s*<\/Button>/);
    });

    it("lets a manager open a closed till from Pay, and tells anyone else who can", () => {
        const till = read("till-screen.tsx");
        expect(till).toContain("const tillClosed = props.tillOpen === false && !tillOpened;");
        expect(till).toContain("openShiftAction({ venueId: props.venueId, float: cents })");
        expect(till).toContain('t("pay.tillClosedAsk")');
        expect(read("service-screen.tsx")).toContain("tillOpen={props.tillOpen}");
    });

    it("names every footer action and labels the course and seat pickers", () => {
        const service = read("service-screen.tsx");
        expect(service).not.toContain('max-sm:sr-only">{t("order.bill")}');
        expect(service).toContain('`${t("order.course")}: ');
        expect(service).toContain('`${t("seats.label")}: ${t("seats.shared")}`');
        expect(read("menu-screen.tsx")).not.toContain('{basic ? null : t("menu.newCategory")}');
    });

    it("tells a waiter on an empty floor to tap a table", () => {
        expect(read("floor-plan.tsx")).toContain('props.byTable.size === 0 ? t("floor.tapHint")');
    });
});
