/**
 * Checks at the bar: which open checks are bar tabs, the quick places at the
 * counter (never one already open), and the name as it is stored.
 */

import { describe, expect, it } from "vitest";
import { barSpots, isBarTab, tabLabel } from "@polaris-app/hospitality/src/model/bar-tabs";

describe("hospitality bar tabs", () => {
    it("is a check with no table, no number to call and no address", () => {
        expect(isBarTab({ tableId: null, pickupNo: null, channel: "" })).toBe(true);
        expect(isBarTab({ tableId: "t", pickupNo: null, channel: "" })).toBe(false);
        expect(isBarTab({ tableId: null, pickupNo: 12, channel: "" })).toBe(false);
        expect(isBarTab({ tableId: null, pickupNo: null, channel: "delivery" })).toBe(false);
    });

    it("offers only the counter's places no open tab is using", () => {
        const spots = barSpots((n) => `Barra ${n}`, ["barra 2", "Paco", " Barra 5 "]);
        expect(spots).toEqual(["Barra 1", "Barra 3", "Barra 4", "Barra 6", "Barra 7", "Barra 8"]);
    });

    it("stores a typed name trimmed, on one line and at most the label's length", () => {
        expect(tabLabel("  el   de\nazul ")).toBe("el de azul");
        expect(tabLabel("   ")).toBe("");
        expect(tabLabel("x".repeat(80))).toHaveLength(60);
    });
});
