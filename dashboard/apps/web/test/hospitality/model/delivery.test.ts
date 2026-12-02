/**
 * Delivery's rules, as the server applies them and the screens show them:
 * the fee (off at 0, none from the free threshold on), the minimum order,
 * the steps a delivery may take and the times each writes, the kitchen's own
 * moves, what the driver collects and the change to carry, the map link, the
 * channel a product is sold on (a schedule saved before delivery existed and
 * migrated keeps what it showed), and the X/Z's channels and drivers.
 */

import { describe, expect, it } from "vitest";
import {
    addressLine,
    belowMinimum,
    boardOrder,
    canMove,
    changeToCarry,
    deliveryFee,
    deliveryLate,
    deliveryStatus,
    kitchenMove,
    knownAddresses,
    mapLink,
    nextStatus,
    NO_TERMS,
    phoneKey,
    stampsFor,
    toCollect,
    toFreeDelivery,
    wantedAtFrom
} from "@polaris-app/hospitality/src/model/delivery";
import { channelOf, readSchedule, scheduleSchema, soldNow, type Clock } from "@polaris-app/hospitality/src/model/availability";
import { channelSales, driverTakings, shiftReport } from "@polaris-app/hospitality/src/model/cash";
import { deliveryDetails, deliveryStepInput } from "@polaris-app/hospitality/src/model/delivery-schemas";
import { openOrderInput } from "@polaris-app/hospitality/src/model/order-schemas";

const terms = { fee: 250, freeOver: 2000, minimum: 1200 };

describe("the fee", () => {
    it("is off with no terms, whatever the order", () => {
        expect(deliveryFee(500, NO_TERMS)).toBe(0);
        expect(deliveryFee(0, NO_TERMS)).toBe(0);
    });

    it("is the venue's fee below the free threshold and nothing from it on", () => {
        expect(deliveryFee(1999, terms)).toBe(250);
        expect(deliveryFee(2000, terms)).toBe(0);
        expect(deliveryFee(5000, terms)).toBe(0);
    });

    it("is always charged with no free threshold", () => {
        expect(deliveryFee(100_000, { fee: 300, freeOver: 0, minimum: 0 })).toBe(300);
    });

    it("says what more makes it free, and nothing when there is no fee or no threshold", () => {
        expect(toFreeDelivery(1500, terms)).toBe(500);
        expect(toFreeDelivery(2500, terms)).toBe(0);
        expect(toFreeDelivery(1500, { fee: 0, freeOver: 2000, minimum: 0 })).toBe(0);
        expect(toFreeDelivery(1500, { fee: 250, freeOver: 0, minimum: 0 })).toBe(0);
    });

    it("never goes negative from bad stored terms", () => {
        expect(deliveryFee(100, { fee: -50, freeOver: 0, minimum: 0 })).toBe(0);
    });
});

describe("the minimum order", () => {
    it("says what is missing below it and nothing at or above it", () => {
        expect(belowMinimum(1000, terms)).toBe(200);
        expect(belowMinimum(1200, terms)).toBe(0);
        expect(belowMinimum(0, terms)).toBe(1200);
    });

    it("is off at 0", () => {
        expect(belowMinimum(1, NO_TERMS)).toBe(0);
    });
});

describe("the steps", () => {
    it("moves one step forward or one back, never back to received nor out of delivered", () => {
        expect(canMove("received", "kitchen")).toBe(true);
        expect(canMove("kitchen", "ready")).toBe(true);
        expect(canMove("ready", "out")).toBe(true);
        expect(canMove("out", "delivered")).toBe(true);
        expect(canMove("received", "out")).toBe(false);
        expect(canMove("out", "ready")).toBe(true);
        expect(canMove("ready", "kitchen")).toBe(true);
        expect(canMove("kitchen", "received")).toBe(false);
        expect(canMove("delivered", "out")).toBe(false);
        expect(canMove("delivered", "canceled")).toBe(false);
        expect(canMove("canceled", "received")).toBe(false);
    });

    it("cancels from any step before delivered", () => {
        for (const from of ["received", "kitchen", "ready", "out"] as const) expect(canMove(from, "canceled")).toBe(true);
    });

    it("names the next step and none after delivered", () => {
        expect(nextStatus("received")).toBe("kitchen");
        expect(nextStatus("out")).toBe("delivered");
        expect(nextStatus("delivered")).toBeNull();
        expect(nextStatus("canceled")).toBeNull();
    });

    it("stamps the step reached and clears the one undone", () => {
        const now = new Date("2026-11-30T20:00:00Z");
        expect(stampsFor("ready", "out", now)).toEqual({ outAt: now });
        expect(stampsFor("out", "ready", now)).toEqual({ outAt: null });
        expect(stampsFor("kitchen", "canceled", now)).toEqual({ canceledAt: now });
    });

    it("reads an unknown stored status as received", () => {
        expect(deliveryStatus("lost")).toBe("received");
        expect(deliveryStatus("out")).toBe("out");
    });
});

describe("the kitchen's moves", () => {
    it("puts a received delivery in the kitchen once something is sent, and ready once all of it is", () => {
        expect(kitchenMove("received", ["pending"])).toBeNull();
        expect(kitchenMove("received", ["sent", "pending"])).toBe("kitchen");
        expect(kitchenMove("kitchen", ["ready", "sent"])).toBeNull();
        expect(kitchenMove("kitchen", ["ready", "ready", "void"])).toBe("ready");
        expect(kitchenMove("received", ["ready"])).toBe("ready");
    });

    it("takes a ready one back on a recall, and never moves one that has left", () => {
        expect(kitchenMove("ready", ["sent", "ready"])).toBe("kitchen");
        expect(kitchenMove("out", ["sent"])).toBeNull();
        expect(kitchenMove("delivered", ["sent"])).toBeNull();
    });
});

describe("the money at the door", () => {
    it("collects what is owed unless it was paid before it left", () => {
        expect(toCollect("cash", 2350)).toBe(2350);
        expect(toCollect("card", 2350)).toBe(2350);
        expect(toCollect("paid", 2350)).toBe(0);
    });

    it("carries the change for the note the customer pays with", () => {
        expect(changeToCarry(2350, 5000)).toBe(2650);
        expect(changeToCarry(2350, 0)).toBe(0);
        expect(changeToCarry(2350, 2000)).toBe(0);
    });
});

describe("the address", () => {
    const address = { street: "Calle Feria", number: "12", floor: "2º B", postcode: "41003", city: "Sevilla" };

    it("reads as a driver reads it", () => {
        expect(addressLine(address)).toBe("Calle Feria 12, 2º B, 41003 Sevilla");
        expect(addressLine({ street: "Plaza Nueva", number: "", floor: "", postcode: "", city: "" })).toBe("Plaza Nueva");
    });

    it("links to OpenStreetMap's search without the floor, and to nothing with no address", () => {
        expect(mapLink(address)).toBe("https://www.openstreetmap.org/search?query=Calle%20Feria%2012%2C%2041003%20Sevilla");
        expect(mapLink({ street: "", number: "", floor: "3º", postcode: "", city: "" })).toBeNull();
    });

    it("finds a repeat customer by the digits of the phone, each address once, newest first", () => {
        expect(phoneKey("+34 600 11-22-33")).toBe("34600112233");
        const row = (at: string, street: string) => ({ ...address, street, name: "Ana", phone: "600 112 233", notes: "", at });
        const known = knownAddresses([row("2026-11-01T20:00:00Z", "Calle Feria"), row("2026-11-20T20:00:00Z", "Calle Feria"), row("2026-11-10T20:00:00Z", "Alameda")]);
        expect(known.map((k) => [k.street, k.at])).toEqual([["Calle Feria", "2026-11-20T20:00:00Z"], ["Alameda", "2026-11-10T20:00:00Z"]]);
    });
});

describe("the time", () => {
    it("is late once the time asked has passed before it was delivered", () => {
        const now = Date.parse("2026-11-30T21:00:00Z");
        expect(deliveryLate("out", "2026-11-30T20:45:00Z", now)).toBe(true);
        expect(deliveryLate("delivered", "2026-11-30T20:45:00Z", now)).toBe(false);
        expect(deliveryLate("received", null, now)).toBe(false);
    });

    it("orders the board by the time wanted, as soon as possible by when it came in", () => {
        const rows = [
            { wantedAt: "2026-11-30T21:30:00Z", receivedAt: "2026-11-30T19:00:00Z" },
            { wantedAt: null, receivedAt: "2026-11-30T20:00:00Z" }
        ];
        expect([...rows].sort(boardOrder)[0]!.wantedAt).toBeNull();
    });

    it("reads a typed time as today, or tomorrow when it is long gone", () => {
        const now = new Date(2026, 10, 30, 23, 50);
        expect(wantedAtFrom(30, now).getDate()).toBe(1);
        expect(wantedAtFrom(23 * 60 + 40, now).getDate()).toBe(30);
        expect(wantedAtFrom(21 * 60 + 30, new Date(2026, 10, 30, 20, 0)).getHours()).toBe(21);
    });
});

describe("channels", () => {
    const clock: Clock = { day: 1, minute: 20 * 60, date: "2026-11-30" };

    it("tells a stored order's channel", () => {
        expect(channelOf({ tableId: "t", channel: "" })).toBe("dineIn");
        expect(channelOf({ tableId: null, channel: "" })).toBe("takeaway");
        expect(channelOf({ tableId: null, channel: "delivery" })).toBe("delivery");
        expect(channelOf({ tableId: null })).toBe("takeaway");
    });

    it("sells a product with no channel listed on every channel, delivery included", () => {
        expect(soldNow(null, clock, "delivery")).toBe(true);
        expect(soldNow(readSchedule({ days: [], from: null, to: null, channels: [] }), clock, "delivery")).toBe(true);
    });

    it("keeps a dine-in-only product off delivery, and a migrated takeaway one on it", () => {
        expect(soldNow(readSchedule({ channels: ["dineIn"] }), clock, "delivery")).toBe(false);
        // What the migration left a schedule that named takeaway: delivery beside it.
        expect(soldNow(readSchedule({ channels: ["takeaway", "delivery"] }), clock, "delivery")).toBe(true);
        expect(soldNow(readSchedule({ channels: ["takeaway"] }), clock, "delivery")).toBe(false);
    });

    it("reads a schedule with all three channels", () => {
        expect(scheduleSchema.parse({ channels: ["dineIn", "takeaway", "delivery"] }).channels).toHaveLength(3);
    });
});

describe("inputs", () => {
    it("takes a delivery with its details on the order's open, and drops the change for card", () => {
        const open = openOrderInput.parse({
            id: "0196f1d2-0000-7000-8000-0000000000c1",
            venueId: "0196f1d2-0000-7000-8000-0000000000d1",
            tableId: null,
            delivery: { name: " Ana ", street: "Calle Feria", payment: "cash", changeFor: 5000 }
        });
        expect(open.delivery).toMatchObject({ name: "Ana", street: "Calle Feria", wantedAt: null, payment: "cash", changeFor: 5000 });
        expect(deliveryDetails.safeParse({ name: "" }).success).toBe(false);
    });

    it("never takes canceled as a board step (canceling voids the check)", () => {
        expect(deliveryStepInput.safeParse({ orderId: "0196f1d2-0000-7000-8000-0000000000c1", from: "out", to: "canceled" }).success).toBe(false);
    });
});

describe("the X and Z", () => {
    const order = (channel: "dineIn" | "takeaway" | "delivery", total: number, deliveryFee = 0) => ({ status: "paid", total, discounts: 0, covers: 0, lines: [], channel, deliveryFee });

    it("splits sales per channel, dine-in first, and sums the delivery fees", () => {
        const orders = [order("delivery", 2500, 250), order("dineIn", 4000), order("delivery", 1800, 250), order("takeaway", 900)];
        expect(channelSales(orders)).toEqual([
            { channel: "dineIn", orders: 1, sales: 4000 },
            { channel: "takeaway", orders: 1, sales: 900 },
            { channel: "delivery", orders: 2, sales: 4300 }
        ]);
        const report = shiftReport({ float: 0, orders, payments: [], moves: [] });
        expect(report.deliveryFees).toBe(500);
    });

    it("counts the cash each driver collected, which the drawer expects back", () => {
        const payments = [
            { method: "cash", amount: 2500, tip: 0, driver: "Luis" },
            { method: "card", amount: 1800, tip: 0, driver: "Luis" },
            { method: "cash", amount: 900, tip: 100, driver: "Marta" },
            { method: "cash", amount: 4000, tip: 0 }
        ];
        expect(driverTakings(payments)).toEqual([
            { name: "Luis", deliveries: 2, cash: 2500, card: 1800 },
            { name: "Marta", deliveries: 1, cash: 1000, card: 0 }
        ]);
        const report = shiftReport({ float: 10_000, orders: [], payments, moves: [] });
        expect(report.expected).toBe(10_000 + 2500 + 1000 + 4000);
        expect(report.drivers.map((d) => d.name)).toEqual(["Luis", "Marta"]);
    });
});
