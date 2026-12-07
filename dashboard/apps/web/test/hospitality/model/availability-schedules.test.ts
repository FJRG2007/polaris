/**
 * Selling hours (owner, 2026-12-07): several stretches a day - a lunch menu and
 * a dinner menu - each with its own days, and hours on a whole category
 * ("alcohol from 12:00", "food while the kitchen is open") read together with
 * each product's own. A schedule saved before there could be several reads
 * exactly as it did. The same functions decide what the till grays out, what
 * the server refuses and what the guest menu shows.
 */

import { describe, expect, it } from "vitest";
import {
    MAX_WINDOWS,
    onSaleNow,
    readSchedule,
    scheduleFrom,
    scheduleSchema,
    soldNow,
    windowsOf,
    type Clock
} from "@polaris-app/hospitality/src/model/availability";
import { onSaleAt } from "@polaris-app/hospitality/src/model/check-view";
import { projectMenu, type MenuSource } from "@polaris-app/hospitality/src/model/public-menu";

const at = (day: number, hhmm: string): Clock => {
    const [h, m] = hhmm.split(":").map(Number);
    return { day, minute: h! * 60 + m!, date: "2026-12-07" };
};

const lunchAndDinner = scheduleFrom(
    [
        { days: [1, 2, 3, 4, 5], from: 13 * 60, to: 16 * 60 },
        { days: [], from: 20 * 60, to: 23 * 60 + 30 }
    ],
    []
);

describe("several stretches of selling hours", () => {
    it("is on sale in any of its stretches and off between them", () => {
        expect(soldNow(lunchAndDinner, at(1, "14:00"), "dineIn")).toBe(true);
        expect(soldNow(lunchAndDinner, at(1, "17:30"), "dineIn")).toBe(false);
        expect(soldNow(lunchAndDinner, at(1, "21:00"), "dineIn")).toBe(true);
        // Lunch is Monday to Friday; dinner every day.
        expect(soldNow(lunchAndDinner, at(6, "14:00"), "dineIn")).toBe(false);
        expect(soldNow(lunchAndDinner, at(6, "21:00"), "dineIn")).toBe(true);
    });

    it("runs a stretch past midnight into the next morning", () => {
        const late = scheduleFrom([{ days: [], from: 22 * 60, to: 2 * 60 }], []);
        expect(soldNow(late, at(5, "23:59"), "dineIn")).toBe(true);
        expect(soldNow(late, at(6, "01:30"), "dineIn")).toBe(true);
        expect(soldNow(late, at(6, "02:00"), "dineIn")).toBe(false);
    });

    it("keeps its channels across every stretch", () => {
        const takeawayLunch = scheduleFrom([{ days: [], from: 13 * 60, to: 16 * 60 }], ["takeaway"]);
        expect(soldNow(takeawayLunch, at(2, "14:00"), "takeaway")).toBe(true);
        expect(soldNow(takeawayLunch, at(2, "14:00"), "dineIn")).toBe(false);
    });

    it("reads a schedule saved before stretches existed exactly as before", () => {
        const old = readSchedule({ days: [5, 6], from: 18 * 60, to: 20 * 60, channels: [] })!;
        expect(windowsOf(old)).toEqual([{ days: [5, 6], from: 1080, to: 1200 }]);
        expect(soldNow(old, at(5, "19:00"), "dineIn")).toBe(true);
        expect(soldNow(old, at(4, "19:00"), "dineIn")).toBe(false);
    });

    it("writes its first stretch where a screen not yet updated reads it", () => {
        expect(lunchAndDinner).toMatchObject({ days: [1, 2, 3, 4, 5], from: 780, to: 960 });
        expect(lunchAndDinner.windows).toHaveLength(2);
    });

    it("holds at most a handful of stretches", () => {
        const many = Array.from({ length: MAX_WINDOWS + 1 }, () => ({ days: [], from: 0, to: 60 }));
        expect(scheduleSchema.safeParse({ windows: many }).success).toBe(false);
        expect(scheduleFrom(many, []).windows).toHaveLength(MAX_WINDOWS);
    });
});

describe("a category's hours on top of each product's own", () => {
    const alcohol = scheduleFrom([{ days: [], from: 12 * 60, to: 2 * 60 }], []);
    const lunchOnly = scheduleFrom([{ days: [], from: 13 * 60, to: 16 * 60 }], []);

    it("needs both to allow it, and either missing is always", () => {
        expect(onSaleNow(null, alcohol, at(1, "11:00"), "dineIn")).toBe(false);
        expect(onSaleNow(null, alcohol, at(1, "12:30"), "dineIn")).toBe(true);
        expect(onSaleNow(lunchOnly, alcohol, at(1, "20:00"), "dineIn")).toBe(false);
        expect(onSaleNow(lunchOnly, alcohol, at(1, "14:00"), "dineIn")).toBe(true);
        expect(onSaleNow(null, null, at(1, "04:00"), "dineIn")).toBe(true);
    });

    it("grays out on the till exactly what the server refuses", () => {
        // Monday 2026-12-07 at 11:00 in Madrid.
        const monday11 = Date.parse("2026-12-07T10:00:00Z");
        expect(onSaleAt(null, "Europe/Madrid", "dineIn", monday11, alcohol)).toBe(false);
        expect(onSaleAt(null, "Europe/Madrid", "dineIn", monday11 + 2 * 3600_000, alcohol)).toBe(true);
        expect(onSaleAt(null, "Europe/Madrid", "dineIn", monday11)).toBe(true);
    });

    it("leaves a category's products off the guest menu outside its hours", () => {
        const dish = (id: string, categoryId: string) => ({
            id,
            categoryId,
            areaId: null,
            name: id,
            description: "",
            price: 500,
            imageUrl: null,
            allergens: [],
            available: true,
            schedule: null
        });
        const source: MenuSource = {
            venue: { name: "Bar Sol", currency: "EUR", country: "ES", timeZone: "" },
            categories: [
                { id: "drinks", name: "Copas", color: "violet", imageUrl: null, schedule: alcohol },
                { id: "tapas", name: "Tapas", color: "amber", imageUrl: null }
            ],
            products: [dish("gin", "drinks"), dish("bravas", "tapas")],
            overrides: [],
            picture: () => null
        };
        const monday11 = Date.parse("2026-12-07T10:00:00Z");
        expect(projectMenu(source, monday11).products.map((p) => p.id)).toEqual(["bravas"]);
        expect(projectMenu(source, monday11 + 2 * 3600_000).products.map((p) => p.id)).toEqual(["gin", "bravas"]);
    });
});
