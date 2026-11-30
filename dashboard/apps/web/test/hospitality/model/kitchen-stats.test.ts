/**
 * What the kitchen reads above its tickets: the same dish summed across
 * tickets however it was typed, the usual prep time of a dish as the median
 * of its bumps (a forgotten bump neither moves it nor counts), the last hour
 * on its own, and "behind" only when a ticket runs well past its slowest dish.
 */

import { describe, expect, it } from "vitest";
import { expectedMinutes, kitchenPace, LONGEST_PREP_MS, MOST_DISHES, PACE_WINDOW_MS, pendingTotals, runningLate } from "@polaris-app/hospitality/src/model/kitchen-stats";

const NOW = Date.parse("2026-11-29T21:00:00");
const bump = (name: string, minutes: number, agoMinutes: number) => ({
    name,
    sentAt: new Date(NOW - (agoMinutes + minutes) * 60_000),
    readyAt: new Date(NOW - agoMinutes * 60_000)
});

describe("pendingTotals", () => {
    it("sums a dish across tickets, ignoring case and spacing, most first", () => {
        const totals = pendingTotals([
            { lines: [{ name: "Croquetas", quantity: 2 }, { name: "Salmorejo", quantity: 1 }] },
            { lines: [{ name: "croquetas ", quantity: 4 }, { name: "Croquetas", quantity: 1 }] },
            { lines: [{ name: "  Salmorejo", quantity: 3 }, { name: "", quantity: 9 }] }
        ]);
        expect(totals).toEqual([
            { name: "Croquetas", quantity: 7, tickets: 2 },
            { name: "Salmorejo", quantity: 4, tickets: 2 }
        ]);
    });

    it("is empty with nothing on screen", () => {
        expect(pendingTotals([])).toEqual([]);
    });
});

describe("kitchenPace", () => {
    it("takes the median per dish, so one slow ticket does not move it", () => {
        const pace = kitchenPace([bump("Tortilla", 8, 200), bump("Tortilla", 9, 150), bump("Tortilla", 60, 100), bump("Caña", 1, 30), bump("Caña", 2, 20)], NOW);
        expect(pace.dishes).toEqual([
            { name: "Tortilla", minutes: 9, count: 3 },
            { name: "Caña", minutes: 2, count: 2 }
        ]);
    });

    it("leaves out a bump forgotten for hours, one before the window, and a dish seen once", () => {
        const forgotten = { name: "Tortilla", sentAt: new Date(NOW - LONGEST_PREP_MS - 120_000), readyAt: new Date(NOW - 60_000) };
        const old = bump("Tortilla", 5, PACE_WINDOW_MS / 60_000 + 10);
        const pace = kitchenPace([forgotten, old, bump("Tortilla", 7, 40), bump("Flan", 3, 10)], NOW);
        expect(pace.dishes).toEqual([]);
        // The last hour still counts what it saw.
        expect(pace.liveCount).toBe(2);
        expect(pace.liveMinutes).toBe(5);
    });

    it("says nothing about the last hour when nothing was bumped in it", () => {
        const pace = kitchenPace([bump("Tortilla", 8, 120), bump("Tortilla", 8, 90)], NOW);
        expect(pace.liveMinutes).toBeNull();
        expect(pace.liveCount).toBe(0);
    });

    it("lists at most the dishes the panel shows", () => {
        const rows = Array.from({ length: MOST_DISHES + 5 }, (_, i) => [bump(`Dish ${i}`, 4, 30), bump(`Dish ${i}`, 4, 40)]).flat();
        expect(kitchenPace(rows, NOW).dishes).toHaveLength(MOST_DISHES);
    });
});

describe("running late", () => {
    const pace = kitchenPace([bump("Arroz", 20, 100), bump("Arroz", 20, 60), bump("Caña", 1, 30), bump("Caña", 1, 20)], NOW);

    it("expects a ticket to take as long as its slowest known dish", () => {
        expect(expectedMinutes(["caña", "Arroz"], pace)).toBe(20);
        expect(expectedMinutes(["Unknown"], pace)).toBeNull();
        expect(expectedMinutes(["Arroz"], null)).toBeNull();
    });

    it("marks a ticket behind at half as long again, never a quick drink a few minutes over", () => {
        expect(runningLate(29, 20)).toBe(false);
        expect(runningLate(30, 20)).toBe(true);
        expect(runningLate(3, 1)).toBe(false);
        expect(runningLate(4, 1)).toBe(true);
        expect(runningLate(90, null)).toBe(false);
    });
});
