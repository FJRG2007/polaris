// @vitest-environment jsdom
/**
 * Every hospitality screen marks the one thing it is for with
 * `data-primary-action`; the headless layout run fails when a marked action is
 * off screen at 1280x800, 1366x768 or 1920x1080, or when a screen has none.
 * This pins the marks in source so a screen cannot quietly lose its own, and
 * checks the phone line that carries the screen's hint.
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PhoneHint } from "@polaris-app/hospitality/src/screens/view-menu";
import { WIDE, WIDE_ICON } from "@polaris-app/hospitality/src/screens/touch";

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({ useHospitalityT: () => (key: string) => key }));

const app = path.resolve(__dirname, "../../../../hospitality/src/screens");
const read = (file: string) => fs.readFileSync(path.join(app, file), "utf8");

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
        const service = read("service-screen.tsx");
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

describe("hospitality phone hint", () => {
    it("shows the screen's hint on its own line below md", () => {
        render(<PhoneHint hint="Toca una mesa para tomar nota" />);
        const line = screen.getByText("Toca una mesa para tomar nota");
        expect(line.closest("[data-screen-hint-compact]")?.className).toContain("md:hidden");
        expect(line.getAttribute("title")).toBe("Toca una mesa para tomar nota");
    });

    it("stays hidden once somebody dismisses it", () => {
        render(<PhoneHint hint="Toca una mesa para tomar nota" />);
        fireEvent.click(screen.getByRole("button", { name: "view.hideHint" }));
        expect(screen.queryByText("Toca una mesa para tomar nota")).toBeNull();
        expect(kept.get("hospitality:hints")).toBe("off");
        // Clearing the choice elsewhere brings the tip back, and leaves the next test a fresh device.
        kept.clear();
        act(() => void window.dispatchEvent(new StorageEvent("storage", { key: "hospitality:hints" })));
        expect(screen.getByText("Toca una mesa para tomar nota")).toBeTruthy();
    });

    it("draws nothing without a hint", () => {
        const { container } = render(<PhoneHint />);
        expect(container.innerHTML).toBe("");
    });

    it("sits under the tab strip in the dashboard and on a linked device", () => {
        expect(read("frame.tsx")).toContain("<PhoneHint hint={props.hint} />");
        expect(read("device-screens.tsx")).toContain("<PhoneHint hint=");
    });

    it("gives its line to the product list on the order screen", () => {
        render(<PhoneHint hint="Toca un producto" />);
        expect(screen.getByText("Toca un producto").closest("[data-screen-hint-compact]")?.className).toContain("[body:has([data-order-screen])_&]:hidden");
        expect(read("service-screen.tsx")).toContain("<section data-order-screen ");
    });
});

describe("hospitality phone height for the product list", () => {
    it("keeps the layout choice in this device's settings, not in a toolbar", () => {
        expect(read("menu-screen.tsx")).not.toContain("setMode(");
        const view = read("view-menu.tsx");
        expect(view).toContain('<span className="max-md:sr-only">{t("view.button")}</span>');
    });

    it("lays the category chips in one row that scrolls sideways", () => {
        expect(read("pda-browse.tsx")).not.toContain("grid-rows-2");
    });
});
