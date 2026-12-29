/**
 * The Service screen's first load is one request, and with the venue the
 * device used last every query starts in the same database round: nothing
 * waits for the menu before asking for the floor.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    started: [] as string[],
    venues: [{ id: "v-1" }] as Array<{ id: string }>,
    gate: null as null | Promise<void>,
    open: () => undefined as void,
    shift: null as null | { id: string }
}));

/** Every query records that it started, then waits on one gate. */
function query<T>(name: string, value: () => T) {
    return vi.fn(async () => {
        db.started.push(name);
        await db.gate;
        return value();
    });
}

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: null, PrismaClientKnownRequestError: class extends Error {} },
    prisma: {
        hospitalityVenue: { findMany: query("venues", () => db.venues), findUnique: query("delivery", () => null) },
        hospitalityCategory: { findMany: query("categories", () => []) },
        hospitalityProduct: { findMany: query("products", () => []) },
        hospitalityModifierSet: { findMany: vi.fn(async () => []) },
        hospitalityPriceOverride: { findMany: query("overrides", () => []) },
        hospitalityStation: { findMany: query("stations", () => []) },
        hospitalityOrderLine: { groupBy: query("sales", () => []) },
        hospitalityRoom: { findMany: query("rooms", () => []) },
        hospitalityOrder: { findMany: query("orders", () => []) },
        hospitalityReservation: { findMany: query("bookings", () => []) },
        hospitalityArea: { findMany: query("areas", () => []) },
        hospitalityPromotion: { findMany: query("offers", () => []) },
        hospitalityShift: { findFirst: query("shift", () => db.shift) }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));

const { readServiceScreen } = await import("@polaris-app/hospitality/src/lib/service-load");

// "orders" three times: the open checks, each table's last paid one, and paid takeaways not collected;
// "bookings": the bookings that hold a table now; "areas" and "offers": area prices and manual offers; "shift": whether the till is open;
// "delivery": the venue's delivery terms.
const ALL = ["venues", "categories", "products", "overrides", "sales", "stations", "rooms", "orders", "orders", "orders", "bookings", "areas", "offers", "shift", "delivery"];

describe("hospitality service first load", () => {
    beforeEach(() => {
        db.started = [];
        db.venues = [{ id: "v-1" }];
        db.gate = new Promise<void>((resolve) => (db.open = resolve));
        db.shift = null;
    });

    it("starts every query at once for the venue this device used last", async () => {
        const answer = readServiceScreen("v-1");
        await new Promise((resolve) => setTimeout(resolve, 0));
        // Nothing has answered yet, and every query is already out.
        expect([...db.started].sort()).toEqual([...ALL].sort());
        db.open();
        const view = await answer;
        expect(view.menu.venueId).toBe("v-1");
        expect(view.service).toEqual({ rooms: [], orders: [], areas: [], manualOffers: [], offerCodes: false, pickups: [], zone: "UTC", tillOpen: false });
        expect(db.started).toHaveLength(ALL.length);
    });

    it("says the till is open when a shift is", async () => {
        db.shift = { id: "s-1" };
        db.open();
        const view = await readServiceScreen("v-1");
        expect(view.service?.tillOpen).toBe(true);
    });

    it("falls back to the first venue when the remembered one is gone, reading its floor once", async () => {
        db.open();
        const view = await readServiceScreen("v-gone");
        expect(view.menu.venueId).toBe("v-1");
        expect(view.service).not.toBeNull();
        // The guess was read and dropped; the real venue's floor read once more.
        expect(db.started.filter((name) => name === "rooms")).toHaveLength(2);
    });

    it("answers no floor when there is no venue yet", async () => {
        db.venues = [];
        db.open();
        const view = await readServiceScreen(null);
        expect(view).toEqual({ menu: { venues: [], venueId: null, categories: [], products: [], modifierSets: [], assignOrg: null }, service: null });
        expect(db.started).not.toContain("rooms");
    });
});
