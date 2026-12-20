// @vitest-environment jsdom
/**
 * Every hospitality screen marks the one thing it is for with
 * `data-primary-action`; the headless layout run fails when a marked action is
 * off screen at 1280x800, 1366x768 or 1920x1080, or when a screen has none.
 * This pins the marks in source so a screen cannot quietly lose its own.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { WIDE, WIDE_ICON } from "@polaris-app/hospitality/src/screens/touch";


const app = path.resolve(__dirname, "../../../../hospitality/src/screens");
const read = (file: string) => fs.readFileSync(path.join(app, file), "utf8");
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

const kept = new Map<string, string>();
const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };

beforeEach(() => vi.stubGlobal("localStorage", storage));
afterEach(() => {
    cleanup();
    kept.clear();
    vi.unstubAllGlobals();
});

describe("hospitality primary actions", () => {
    it.each([
        "floor-plan.tsx",
        // The order screen's Send / Charge are pinned in its action bar.
        "order-action-bar.tsx",
        "kitchen-screen.tsx",
        "expo-screen.tsx",
        "station-messages.tsx",
        "pickup-status.tsx",
        "till-screen.tsx",
        "reports-screen.tsx",
        "pricing-panel.tsx",
        "menu-screen.tsx",
        "reservations-screen.tsx",
        "devices-screen.tsx",
        "order-dialogs.tsx"
    ])("%s marks its primary action", (file) => {
        expect(read(file)).toContain("data-primary-action");
    });

    it("pins the order screen's Send or Charge, filled, in its action bar", () => {
        const service = flat(read("service-screen.tsx"));
        expect(service).toContain("<OrderActionBar");
        expect(service).toContain("filled: nothingToSend");
        expect(service).toMatch(/id: "send", [^\n]*filled: !nothingToSend/);
    });

    it("keeps the price editors' Save pinned under their scrolling body", () => {
        const pricing = read("pricing-panel.tsx");
        expect(pricing).toMatch(/const FOOT = "sticky bottom-0/);
        expect(pricing.match(/<div className=\{FOOT\}>/g)?.length).toBe(3);
    });

    it("never paints a room switch or a report period in the action color", () => {
        expect(read("service-screen.tsx")).not.toContain('variant={r.id === room.id ? "primary"');
        expect(read("reports-screen.tsx")).not.toContain('variant={query.preset === preset ? "primary"');
    });

    it("grows the floor's controls and legend on a big screen", () => {
        expect(WIDE).toContain("2xl:h-12");
        expect(WIDE_ICON).toContain("2xl:size-12");
        const floor = read("floor-plan.tsx");
        expect(floor).toContain("WIDE_ICON");
        expect(floor).toContain("2xl:gap-x-5 2xl:text-sm");
    });
});

describe("hospitality header", () => {
    it("is the screen's title alone, and a linked device reaches its own settings from a tab", () => {
        expect(read("frame.tsx")).not.toContain("ViewMenu");
        expect(read("frame.tsx")).not.toContain("PhoneHint");
        expect(read("device-screens.tsx")).toContain("<DeviceSettingsPage");
        expect(read("venue-settings.tsx")).toContain("<ViewPrefsFields />");
    });
});

describe("hospitality phone height for the product list", () => {
    it("keeps the layout choice in this device's settings, not in a toolbar", () => {
        expect(read("menu-screen.tsx")).not.toContain("setMode(");
    });

    it("lays the category chips in one row that scrolls sideways", () => {
        expect(read("pda-browse.tsx")).not.toContain("grid-rows-2");
    });
});
