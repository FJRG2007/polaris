// @vitest-environment jsdom
/**
 * BUG-0203: Hospitality's pages were slow to open. The rule they are held to:
 * the page answers with the frame at once and a sketch where the screen will
 * be, the screen reads its own data in the browser, and the server waits only
 * on who is asking and what they may open.
 */

import fs from "node:fs";
import path from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
    manager: true,
    calls: [] as string[],
    gate: null as null | Promise<void>
}));

vi.mock("next/navigation", () => ({
    notFound: () => {
        throw new Error("NEXT_NOT_FOUND");
    }
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        session: {
            requirePermission: async (permission: string) => {
                session.calls.push(`require ${permission}`);
                await session.gate;
                session.calls.push(`allowed ${permission}`);
                return { id: "user-1" };
            },
            requireUser: async () => ({ id: "user-1" }),
            sessionCan: async (_user: unknown, permission: string) => {
                session.calls.push(`can ${permission}`);
                return permission === "hospitality.manage" && session.manager;
            }
        }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => `t:${key}` }));
vi.mock("@polaris-app/hospitality/src/screens/view-menu", () => ({ ViewMenu: () => null, PhoneHint: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/connection", () => ({ DegradedBanner: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/print-agent", () => ({ PrintAgent: () => null }));
// The venue picker in the app bar is its own test (venue-picker.test.tsx).
vi.mock("@polaris-app/hospitality/src/screens/venue-picker", () => ({ VenuePicker: () => null }));
// A screen whose browser module has not arrived yet draws nothing, as `AppBundleMount` does.
const pending = () => null;
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({ HospitalityScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/service-screen", () => ({ ServiceScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/kitchen-screen", () => ({ KitchenScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/expo-screen", () => ({ ExpoScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/calling-screen", () => ({ CallingScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/delivery-screen", () => ({ DeliveryScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/reservations-screen", () => ({ ReservationsScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/customer-display", () => ({ CustomerDisplay: pending }));
vi.mock("@polaris-app/hospitality/src/screens/till-screen", () => ({ TillScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/devices-screen", () => ({ DevicesScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/reports-screen", () => ({ ReportsScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/clock-screen", () => ({ ClockScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/stock-screen", () => ({ StockScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/customers-screen", () => ({ CustomersScreen: pending }));
vi.mock("@polaris-app/hospitality/src/screens/settings-screen", () => ({ SettingsScreen: pending }));

const { HOSPITALITY_SCREENS, hospitalityHref } = await import("@polaris-app/hospitality/src/screens/sections");
const { default: HospitalityPage } = await import("@polaris-app/hospitality/src/routes/hospitality/[[...path]]/page");
const { default: HospitalityLoading } = await import("@/app/(app)/hospitality/loading");

const app = path.resolve(__dirname, "../../../../hospitality");
const pageSource = fs.readFileSync(path.join(app, "src/routes/hospitality/[[...path]]/page.tsx"), "utf8");
const page = (route: string[]) => HospitalityPage({ params: Promise.resolve<Record<string, string | string[]>>(route.length ? { path: route } : {}) });

afterEach(() => {
    cleanup();
    session.manager = true;
    session.calls = [];
    session.gate = null;
});

describe("a Hospitality page answers before its data (BUG-0203)", () => {
    it.each(HOSPITALITY_SCREENS.map((x) => [hospitalityHref(x), x] as const))("%s draws the frame and a sketch of the screen", async (_href, route) => {
        const { container } = render(await page(route.path ? [route.path] : []));
        const work = container.querySelector("[data-hospitality-work]");
        const sketch = container.querySelector("[data-hospitality-screen-skeleton]");
        expect(work).not.toBeNull();
        expect(sketch).not.toBeNull();
        // The sketch is the work area's last child, shown only while it is the only one:
        // the screen's first element, whatever it is, hides it with no script.
        expect(sketch?.parentElement).toBe(work);
        expect(work?.lastElementChild).toBe(sketch);
        expect(sketch?.className.split(" ")).toEqual(expect.arrayContaining(["hidden", "only:block"]));
        expect(sketch?.getAttribute("aria-busy")).toBe("true");
        expect(sketch?.querySelector(".animate-pulse")).not.toBeNull();
    });

    it("asks whether the reader manages without waiting for the first check to answer", async () => {
        let open = () => undefined as void;
        session.gate = new Promise<void>((resolve) => {
            open = resolve;
        });
        const drawn = page([]);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(session.calls).toContain("can hospitality.manage");
        expect(session.calls).not.toContain("allowed hospitality.use");
        open();
        await drawn;
    });

    it("still refuses a waiter a manager's screen", async () => {
        session.manager = false;
        await expect(page(["till"])).rejects.toThrow("NEXT_NOT_FOUND");
    });

    it("reads no screen data on the server", () => {
        // What the page may import: the host, its words, the screens' frame and route table,
        // React's Fragment, the venue choice read from the address (pure, no data), and
        // the cast that hands over the app's own permission keys (no data).
        const imports = [...pageSource.matchAll(/from "([^"]+)"/g)].map((match) => match[1] ?? "");
        for (const spec of imports) {
            const allowed =
                spec === "react" ||
                spec === "next/navigation" ||
                spec === "../../../model/venue-choice" ||
                spec === "@polaris/app-host" ||
                spec === "../../../lib/i18n" ||
                spec === "../../../lib/own-permission" ||
                spec.startsWith("../../../screens/");
            expect(allowed, spec).toBe(true);
        }
        // One await, on the session checks, the route and the words, all at once.
        expect(pageSource.match(/\bawait\b/g)).toHaveLength(1);
        expect(pageSource).toMatch(/await Promise\.all\(\[/);
    });

    it("shows the hospitality frame, not the generic sketch, while the page is drawn", () => {
        const { container } = render(<HospitalityLoading />);
        const frame = container.firstElementChild;
        expect(frame?.className).toContain("page-bleed");
        expect(frame?.getAttribute("aria-busy")).toBe("true");
        expect(container.querySelectorAll(".animate-pulse").length).toBeGreaterThan(1);
    });
});
