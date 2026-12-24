/**
 * The venue feed between Hospitality and Finance: declared in both manifests,
 * registered by core without naming either app, checked against the contract
 * on Finance's side, and summed into a venue's figures.
 */

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { appConsumesFeed, appFeedProviders, registerAppFeeds, retainAppFeeds } from "@polaris/core";
import {
    lineCents,
    monthAnswer,
    monthsToSync,
    purchasesBySupplier,
    shiftMonth,
    VENUE_LEDGER,
    venueMetrics
} from "@polaris-app/finance/src/model/venue-ledger";
import { readAppPackage } from "../../../../../scripts/app-package.mjs";

const read = (app: string) => readAppPackage(join(__dirname, `../../../../${app}/package.json`));

describe("the venue-ledger contract", () => {
    it("is provided by Hospitality behind its reports permission and consumed by Finance", () => {
        expect(read("hospitality").polaris.catalog.feeds.provides).toEqual([
            { contract: VENUE_LEDGER, permission: "hospitality.reports.read" },
            // The time spans bookings hold, for a network that wants to give access for exactly them.
            { contract: "access-windows/1", permission: "hospitality.reservations.read" }
        ]);
        expect(read("finance").polaris.catalog.feeds.consumes).toEqual([VENUE_LEDGER]);
    });

    it("is registered by core for whoever declares it, and forgotten with the app", () => {
        registerAppFeeds("test-provider", "Provider", {
            provides: [
                { contract: "thing/1", permission: "test-provider.read" },
                { contract: "thing/2", permission: "other-app.read" }
            ],
            consumes: []
        });
        registerAppFeeds("test-consumer", "Consumer", { provides: [], consumes: ["thing/1"] });
        expect(appFeedProviders("thing/1")).toEqual([
            { app: "test-provider", appName: "Provider", permission: "test-provider.read" }
        ]);
        // A permission outside the provider's own is never accepted.
        expect(appFeedProviders("thing/2")).toEqual([]);
        expect(appConsumesFeed("test-consumer", "thing/1")).toBe(true);
        expect(appConsumesFeed("test-consumer", "thing/2")).toBe(false);
        retainAppFeeds(["test-consumer"]);
        expect(appFeedProviders("thing/1")).toEqual([]);
        retainAppFeeds([]);
    });
});

const month = {
    venue: { id: "v1", name: "Bar Centro", currency: "EUR" },
    month: "2026-11",
    complete: true,
    totals: {
        gross: 120_000,
        sales: 110_000,
        discounts: 10_000,
        tips: 3_000,
        refunds: 1_500,
        orders: 400,
        covers: 600
    },
    days: [{ day: "2026-11-01", sales: 5_000, orders: 20, covers: 30 }],
    categories: [{ name: "Drinks", gross: 70_000, quantity: 900 }],
    closings: [
        { id: "s1", zNumber: 12, closedAt: "2026-11-01T23:00:00Z", counted: 5_000, expected: 5_000 }
    ],
    purchases: [
        {
            id: "p1",
            number: 1,
            receivedAt: "2026-11-03T09:00:00Z",
            supplier: { id: "a", name: "Bebidas Norte", taxId: "B1" },
            lines: [
                {
                    id: "l1",
                    name: "Cerveza",
                    category: "Drinks",
                    code: "",
                    unit: "l",
                    quantity: 30,
                    unitCost: 150
                }
            ]
        },
        {
            id: "p2",
            number: 2,
            receivedAt: "2026-11-10T09:00:00Z",
            supplier: { id: "a", name: "Bebidas Norte", taxId: "B1" },
            lines: [
                {
                    id: "l2",
                    name: "Agua",
                    category: "Drinks",
                    code: "",
                    unit: "unit",
                    quantity: 2.5,
                    unitCost: 33
                }
            ]
        },
        {
            id: "p3",
            number: 3,
            receivedAt: null,
            supplier: { id: "b", name: "Frutas Sol", taxId: "" },
            lines: [
                {
                    id: "l3",
                    name: "Limones",
                    category: "Food",
                    code: "",
                    unit: "kg",
                    quantity: 4,
                    unitCost: 120
                }
            ]
        }
    ]
};

describe("a venue's month", () => {
    it("accepts the contract and refuses anything else", () => {
        expect(monthAnswer.safeParse(month).success).toBe(true);
        expect(
            monthAnswer.safeParse({ ...month, totals: { ...month.totals, sales: "lots" } }).success
        ).toBe(false);
        expect(monthAnswer.safeParse({ ...month, month: "November" }).success).toBe(false);
    });

    it("costs purchases per line and per supplier", () => {
        expect(lineCents({ quantity: 2.5, unitCost: 33 })).toBe(83);
        expect(purchasesBySupplier(monthAnswer.parse(month).purchases)).toEqual([
            { name: "Bebidas Norte", taxId: "B1", cents: 4_583 },
            { name: "Frutas Sol", taxId: "", cents: 480 }
        ]);
    });

    it("reads 13 months the first time, then only what is not complete", () => {
        expect(monthsToSync("", "2026-12")).toHaveLength(13);
        expect(monthsToSync("", "2026-12")[0]).toBe("2025-12");
        expect(monthsToSync("2026-10", "2026-12")).toEqual(["2026-11", "2026-12"]);
        expect(monthsToSync("2026-12", "2026-12")).toEqual([]);
        expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    });

    it("sums months into sales, food cost and margin", () => {
        const base = {
            tipsCents: 100,
            refundsCents: 50,
            discountsCents: 0,
            covers: 10,
            categories: [{ name: "Drinks", cents: 600 }],
            suppliers: [{ name: "Bebidas Norte", cents: 300 }]
        };
        const metrics = venueMetrics([
            { month: "2026-10", salesCents: 1_000, purchasesCents: 300, orders: 10, ...base },
            {
                month: "2026-11",
                salesCents: 1_000,
                purchasesCents: 500,
                orders: 10,
                ...base,
                suppliers: [{ name: "Frutas Sol", cents: 500 }]
            }
        ]);
        expect(metrics).toMatchObject({
            salesCents: 2_000,
            purchasesCents: 800,
            foodCostBps: 4_000,
            marginCents: 1_200,
            tipsCents: 200,
            averageTicketCents: 100
        });
        expect(metrics.suppliers).toEqual([
            { name: "Frutas Sol", cents: 500 },
            { name: "Bebidas Norte", cents: 300 }
        ]);
        expect(venueMetrics([]).foodCostBps).toBeNull();
    });
});
