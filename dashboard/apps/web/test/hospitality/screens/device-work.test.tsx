// @vitest-environment jsdom
/**
 * A linked device opens the screens of its role and no other: a waiter's
 * handheld has no Kitchen tab and cannot land on the kitchen even when the
 * device remembered it from before (BUG-0107); a kitchen screen opens on the
 * tickets. The server refuses the same work (device-roles-enforced.test.ts).
 */

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris-app/hospitality/src/screens/i18n", () => ({ useHospitalityT: () => (key: string) => key }));
vi.mock("@polaris-app/hospitality/src/screens/connection", () => ({ DegradedBanner: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/print-agent", () => ({ PrintAgent: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/offline", () => ({ queuedCount: async () => 0 }));
vi.mock("@polaris-app/hospitality/src/screens/service-screen", () => ({ ServiceScreen: () => <p>service-screen</p> }));
vi.mock("@polaris-app/hospitality/src/screens/kitchen-screen", () => ({ KitchenScreen: () => <p>kitchen-screen</p> }));
vi.mock("@polaris-app/hospitality/src/screens/calling-screen", () => ({ CallingScreen: () => <p>calling-screen</p> }));
vi.mock("@polaris-app/hospitality/src/screens/expo-screen", () => ({ ExpoScreen: () => <p>expo-screen</p> }));
vi.mock("@polaris-app/hospitality/src/screens/customer-display", () => ({ CustomerDisplay: () => <p>display-screen</p> }));
vi.mock("@polaris-app/hospitality/src/screens/reservations-screen", () => ({ ReservationsScreen: () => <p>reservations-screen</p> }));
vi.mock("@polaris-app/hospitality/src/screens/clock-screen", () => ({ ClockTerminal: () => <p>clock-screen</p> }));
vi.mock("@polaris-app/hospitality/src/screens/staff-gate", () => ({ StaffGate: ({ children }: { children: unknown }) => children }));

const { DeviceWork } = await import("@polaris-app/hospitality/src/screens/device-screens");

const kept = new Map<string, string>();
const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), clear: () => kept.clear() };

beforeEach(() => {
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    kept.clear();
});

describe("hospitality device work by role", () => {
    it("gives a handheld the service screen only, even if it remembered the kitchen", async () => {
        storage.setItem("hospitality:device-work", "kitchen");
        render(<DeviceWork name="PDA 1" role="handheld" />);
        expect(await screen.findByText("service-screen")).toBeTruthy();
        expect(screen.queryByText("kitchen-screen")).toBeNull();
        expect(screen.queryByRole("button", { name: "tabs.kitchen" })).toBeNull();
        // Its other screen is the time clock.
        expect(screen.getByRole("button", { name: "tabs.clock" })).toBeTruthy();
    });

    it("opens a kitchen screen on the tickets, with the pickup board beside them", async () => {
        render(<DeviceWork name="Grill" role="kds" />);
        expect(await screen.findByText("kitchen-screen")).toBeTruthy();
        const tabs = within(screen.getByRole("navigation", { name: "tabs.label" }));
        expect(tabs.getAllByRole("button").map((b) => b.textContent)).toEqual(["tabs.kitchen", "tabs.pass", "tabs.calling", "tabs.clock", "view.button"]);
        // How this screen looks is set from the strip itself, outside the tabs that scroll.
        expect(screen.getByRole("button", { name: "view.title" }).textContent).toBe("view.button");
    });
});
