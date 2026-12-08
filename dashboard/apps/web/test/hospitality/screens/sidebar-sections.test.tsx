// @vitest-environment jsdom
/**
 * BUG-0190: Hospitality listed its fourteen screens as a strip of its own inside
 * the page. They are Polaris' rail and phone drawer entries now, as every app's
 * are: declared once in `APP_SECTIONS.hospitality` (icons, labels in en-US and
 * es-ES, the manager gate), served one route each by the page, and the page
 * draws no second list of them.
 *
 * BUG-0202: the venue's settings are a screen of their own in that rail,
 * Settings, a manager's like the register (the save they make needs
 * `hospitality.manage`), instead of only a dialog under the Menu's "...".
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const session = vi.hoisted(() => ({ manager: true }));

vi.mock("next/navigation", () => ({
    notFound: () => {
        throw new Error("NEXT_NOT_FOUND");
    }
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        session: {
            requirePermission: async () => ({ id: "user-1" }),
            requireUser: async () => ({ id: "user-1" }),
            sessionCan: async (_user: unknown, permission: string) => permission === "hospitality.manage" && session.manager
        }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => `t:${key}` }));
vi.mock("@polaris-app/hospitality/src/screens/view-menu", () => ({
    ViewMenu: (props: { hint?: string; menu?: boolean }) => (
        <div data-testid="view-menu" data-menu={props.menu === false ? "off" : "on"}>
            {props.hint}
        </div>
    ),
    PhoneHint: () => null
}));
vi.mock("@polaris-app/hospitality/src/screens/connection", () => ({ DegradedBanner: () => null }));
vi.mock("@polaris-app/hospitality/src/screens/print-agent", () => ({ PrintAgent: () => null }));
// The venue picker in the app bar is its own test (venue-picker.test.tsx).
vi.mock("@polaris-app/hospitality/src/screens/venue-picker", () => ({ VenuePicker: () => null }));
const stub = (name: string) => () => <div data-testid="screen">{name}</div>;
vi.mock("@polaris-app/hospitality/src/screens/menu-screen", () => ({ HospitalityScreen: stub("menu") }));
vi.mock("@polaris-app/hospitality/src/screens/service-screen", () => ({ ServiceScreen: stub("service") }));
vi.mock("@polaris-app/hospitality/src/screens/kitchen-screen", () => ({ KitchenScreen: stub("kitchen") }));
vi.mock("@polaris-app/hospitality/src/screens/expo-screen", () => ({ ExpoScreen: stub("pass") }));
vi.mock("@polaris-app/hospitality/src/screens/calling-screen", () => ({ CallingScreen: stub("calling") }));
vi.mock("@polaris-app/hospitality/src/screens/delivery-screen", () => ({ DeliveryScreen: stub("delivery") }));
vi.mock("@polaris-app/hospitality/src/screens/reservations-screen", () => ({ ReservationsScreen: stub("reservations") }));
vi.mock("@polaris-app/hospitality/src/screens/customer-display", () => ({ CustomerDisplay: stub("display") }));
vi.mock("@polaris-app/hospitality/src/screens/till-screen", () => ({ TillScreen: stub("till") }));
vi.mock("@polaris-app/hospitality/src/screens/devices-screen", () => ({ DevicesScreen: stub("devices") }));
vi.mock("@polaris-app/hospitality/src/screens/reports-screen", () => ({ ReportsScreen: stub("reports") }));
vi.mock("@polaris-app/hospitality/src/screens/clock-screen", () => ({ ClockScreen: stub("clock") }));
vi.mock("@polaris-app/hospitality/src/screens/stock-screen", () => ({ StockScreen: stub("stock") }));
vi.mock("@polaris-app/hospitality/src/screens/customers-screen", () => ({ CustomersScreen: stub("customers") }));
vi.mock("@polaris-app/hospitality/src/screens/new-venue", () => ({ NewVenueDialog: () => <div data-testid="new-venue" /> }));
vi.mock("@polaris-app/hospitality/src/screens/settings-screen", () => ({ SettingsScreen: stub("settings") }));

const { APP_SECTIONS, resolveSubapp, sectionGroups, sectionOffered } = await import("@/lib/apps");
const { SETTINGS_PAGES, settingsHref } = await import("@polaris-app/hospitality/src/model/settings-sections");
const { HOSPITALITY_SCREENS, hospitalityHref } = await import("@polaris-app/hospitality/src/screens/sections");
const { BY_MANAGE, granting } = await import("@polaris-app/hospitality/src/lib/own-permission");
const { default: HospitalityPage } = await import("@polaris-app/hospitality/src/routes/hospitality/[[...path]]/page");
const navOf = (locale: string) =>
    JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../messages/${locale}/nav.json`), "utf8")) as { labels: Record<string, string> };
const enNav = navOf("en-US");
const esNav = navOf("es-ES");

/**
 * What the rail is handed for a role holding `grants`: each key a section names,
 * asked the way `heldSectionPermissions` asks it, where a finer key is held by
 * whoever holds the coarse one that grants it.
 */
const heldBy = (sections: readonly { needs?: string }[], grants: readonly string[]) =>
    [...new Set(sections.flatMap((section) => (section.needs ? [section.needs] : [])))].filter((key) =>
        granting(key as Parameters<typeof granting>[0]).some((grant) => grants.includes(grant))
    );

afterEach(() => {
    cleanup();
    session.manager = true;
});

const page = (path: string[], query: Record<string, string> = {}) =>
    HospitalityPage({ params: Promise.resolve<Record<string, string | string[]>>(path.length ? { path } : {}), searchParams: Promise.resolve(query) });

describe("Hospitality's screens in Polaris' rail (BUG-0190)", () => {
    const rail = APP_SECTIONS.hospitality ?? [];

    it("declares all fifteen screens once, in the order the page serves them", () => {
        expect(rail).toHaveLength(15);
        expect(rail.map((section) => section.href)).toEqual(HOSPITALITY_SCREENS.map(hospitalityHref));
        expect(new Set(rail.map((section) => section.href)).size).toBe(15);
        for (const section of rail) {
            expect(section.icon).toBeTruthy();
            expect(section.hidden).toBeFalsy();
        }
    });

    it("gives every screen a label in en-US and es-ES", () => {
        for (const section of rail) {
            expect(enNav.labels[section.label], section.label).toBeTruthy();
            expect(esNav.labels[section.label], section.label).toBeTruthy();
        }
        expect(esNav.labels.Register).toBe("Caja");
        expect(esNav.labels["Customer screen"]).toBe("Pantalla cliente");
        expect(esNav.labels.Settings).toBe("Ajustes");
    });

    // Each manager screen names the finer key its own actions check; every one of
    // them is granted by hospitality.manage, so a role stored before the split
    // sees exactly these, and nothing a waiter holds opens one.
    it("keeps the manager-only screens behind what hospitality.manage grants, and only those", () => {
        const manager: readonly string[] = BY_MANAGE;
        const gated = rail.filter((section) => section.needs && manager.includes(section.needs)).map((section) => section.href);
        expect(gated).toEqual(HOSPITALITY_SCREENS.filter((x) => x.manager).map(hospitalityHref));
        expect(gated).toEqual([
            "/hospitality/till",
            "/hospitality/reports",
            "/hospitality/customers",
            "/hospitality/stock",
            "/hospitality/devices",
            "/hospitality/settings"
        ]);
        expect(rail.every((section) => !section.needs || manager.includes(section.needs))).toBe(true);
        const gate = { isAdmin: false, installed: [], desktop: true, phone: false };
        const offered = (grants: string[]) => rail.filter((section) => sectionOffered(section, { ...gate, held: heldBy(rail, grants) })).map((section) => section.href);
        expect(offered(["hospitality.use", "hospitality.manage"])).toEqual(HOSPITALITY_SCREENS.map(hospitalityHref));
        expect(offered(["hospitality.use"])).toEqual(rail.filter((section) => !section.needs).map((section) => section.href));
    });
});

describe("Hospitality's rail in groups (BUG-0212)", () => {
    const rail = APP_SECTIONS.hospitality ?? [];
    const GROUPS = {
        Floor: ["Service", "Pickup", "Delivery", "Bookings", "Customer screen"],
        Kitchen: ["Kitchen", "Pass"],
        Sales: ["Register", "Reports", "Customers"],
        Management: ["Menu", "Stock", "Clock"],
        Administration: ["Devices", "Settings"]
    };

    it("puts every screen under a heading, each heading's screens together, in this order", () => {
        const drawn = sectionGroups(rail, "Hospitality", (label) => label);
        expect(drawn.map((group) => [group.label, group.items.map((item) => item.label)])).toEqual(Object.entries(GROUPS));
        // Declared together, so the rail and the page's route table read the same way.
        expect(rail.map((section) => section.group)).toEqual(Object.entries(GROUPS).flatMap(([group, items]) => items.map(() => group)));
    });

    it("names every heading in en-US and es-ES", () => {
        for (const group of Object.keys(GROUPS)) {
            expect(enNav.labels[group], group).toBeTruthy();
            expect(esNav.labels[group], group).toBeTruthy();
        }
        expect([esNav.labels.Floor, esNav.labels.Kitchen, esNav.labels.Sales, esNav.labels.Management, esNav.labels.Administration]).toEqual([
            "Sala",
            "Cocina",
            "Ventas",
            "Gestión",
            "Administración"
        ]);
    });

    it("leaves a waiter no heading whose screens are all a manager's", () => {
        const waiter = rail.filter((section) => !section.needs);
        const drawn = sectionGroups(waiter, "Hospitality", (label) => label);
        expect(drawn.map((group) => group.label)).toEqual(["Floor", "Kitchen", "Management"]);
        expect(drawn.find((group) => group.label === "Management")?.items.map((item) => item.label)).toEqual(["Menu", "Clock"]);
    });
});

describe("every Hospitality route renders its own screen", () => {
    it.each(HOSPITALITY_SCREENS.map((x) => [hospitalityHref(x), x] as const))("%s", async (_href, route) => {
        render(await page(route.path ? [route.path] : []));
        expect(screen.getByTestId("screen").textContent).toBe(route.path || "service");
        expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(`t:${route.key}`);
        // Settings is only its title: its pages are the rail, and the Device button lives on its Device page.
        const settings = route.path === "settings";
        expect(screen.getByTestId("view-menu").textContent).toBe(settings ? "" : `t:${route.hint}`);
        expect(screen.getByTestId("view-menu").getAttribute("data-menu")).toBe(settings ? "off" : "on");
        // The rail is the list of screens: the page draws no second one.
        expect(screen.queryByRole("navigation")).toBeNull();
        expect(screen.queryAllByRole("link")).toHaveLength(0);
    });

    it("answers a manager's screen with a 404 for a waiter", async () => {
        session.manager = false;
        for (const route of HOSPITALITY_SCREENS.filter((x) => x.manager)) {
            await expect(page([route.path])).rejects.toThrow("NEXT_NOT_FOUND");
        }
        render(await page(["kitchen"]));
        expect(screen.getByTestId("screen").textContent).toBe("kitchen");
    });

    it("answers an address that is no screen with a 404", async () => {
        await expect(page(["nope"])).rejects.toThrow("NEXT_NOT_FOUND");
        await expect(page(["menu", "extra"])).rejects.toThrow("NEXT_NOT_FOUND");
    });
});

describe("the venue picked in the rail (BUG-0194)", () => {
    it("names where this account's last pick is kept, for the screens to read", async () => {
        const { container } = render(await page(["kitchen"]));
        expect(container.querySelector("[data-hospitality-venue-key]")?.getAttribute("data-hospitality-venue-key")).toBe("hospitality:venue:user-1");
    });

    it("opens New venue for a manager who asked for it, and never for a waiter", async () => {
        render(await page(["till"], { new: "venue" }));
        expect(screen.getByTestId("new-venue")).toBeTruthy();
        cleanup();
        render(await page(["till"]));
        expect(screen.queryByTestId("new-venue")).toBeNull();
        cleanup();
        session.manager = false;
        render(await page(["kitchen"], { new: "venue" }));
        expect(screen.queryByTestId("new-venue")).toBeNull();
        expect(screen.getByTestId("screen").textContent).toBe("kitchen");
    });

    it("draws the same screen whichever venue the address names, and ignores one that is no venue id", async () => {
        render(await page(["pass"], { venue: "0190f0a0-0000-7000-8000-00000000000b" }));
        expect(screen.getByTestId("screen").textContent).toBe("pass");
        cleanup();
        render(await page(["pass"], { venue: "<script>" }));
        expect(screen.getByTestId("screen").textContent).toBe("pass");
    });
});

/**
 * BUG-0255: with Settings open, its pages are the rail - the way Runners' are
 * inside Apps - declared in Hospitality's manifest (`subapps`), not a second
 * list inside the page.
 */
describe("Hospitality's settings pages in Polaris' rail (BUG-0255)", () => {
    const hospitalityEn = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../../hospitality/messages/en-US/hospitality.json"), "utf8")) as { settingsPages: Record<string, string> };
    const hospitalityEs = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../../hospitality/messages/es-ES/hospitality.json"), "utf8")) as { settingsPages: Record<string, string> };

    it("takes the rail over on every settings page, with every page at its own address, in order", () => {
        for (const page of SETTINGS_PAGES) {
            const subapp = resolveSubapp(settingsHref(page));
            expect(subapp?.id, page).toBe("hospitality-settings");
            expect(subapp?.sections.map((section) => section.href)).toEqual(SETTINGS_PAGES.map(settingsHref));
        }
        // "Back" returns to Hospitality.
        expect(resolveSubapp("/hospitality/settings")?.parent.href).toBe("/hospitality");
        expect(resolveSubapp("/hospitality/settings")?.parentAppId).toBe("hospitality");
        // Anywhere else in Hospitality the rail is its own screens.
        expect(resolveSubapp("/hospitality")).toBeNull();
        expect(resolveSubapp("/hospitality/kitchen")).toBeNull();
        expect(resolveSubapp("/hospitality/settingsx")).toBeNull();
    });

    it("names each page as the page itself does, in en-US and es-ES", () => {
        const subapp = resolveSubapp("/hospitality/settings")!;
        expect(subapp.sections.map((section) => section.label)).toEqual(SETTINGS_PAGES.map((page) => hospitalityEn.settingsPages[page]));
        expect(subapp.sections.map((section) => esNav.labels[section.label])).toEqual(SETTINGS_PAGES.map((page) => hospitalityEs.settingsPages[page]));
        expect(enNav.labels[subapp.label]).toBe("Settings");
        for (const section of subapp.sections) expect(section.icon, section.label).toBeTruthy();
    });

    it("offers the pages to a manager only, as the settings screen itself is", () => {
        const sections = resolveSubapp("/hospitality/settings")!.sections;
        const gate = { isAdmin: false, installed: [], desktop: true, phone: false };
        expect(sections.filter((section) => sectionOffered(section, { ...gate, held: heldBy(sections, ["hospitality.use", "hospitality.manage"]) }))).toHaveLength(SETTINGS_PAGES.length);
        expect(sections.filter((section) => sectionOffered(section, { ...gate, held: heldBy(sections, ["hospitality.use"]) }))).toHaveLength(0);
        expect(sections.filter((section) => sectionOffered(section, { ...gate, held: heldBy(sections, []) }))).toHaveLength(0);
    });

    it("sketches the open settings page from the server before the screen loads", async () => {
        session.manager = true;
        const { container } = render(await page(["settings", "printers"]));
        expect(container.querySelector("[data-hospitality-screen-skeleton] [data-settings-skeleton]")?.getAttribute("data-settings-skeleton")).toBe("printers");
    });
});
