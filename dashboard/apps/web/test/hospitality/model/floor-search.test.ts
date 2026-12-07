import { describe, expect, it } from "vitest";
import { checkFound, floorMatch, tableFound } from "@polaris-app/hospitality/src/model/floor-search";

describe("floorMatch", () => {
    it("finds everything while nothing is typed", () => {
        expect(floorMatch("", ["Mesa 4"])).toBe(true);
        expect(floorMatch("  # ", ["Mesa 4"])).toBe(true);
    });

    it("finds a table by the start of its number, not by a digit inside another", () => {
        expect(floorMatch("1", ["Mesa 1"])).toBe(true);
        expect(floorMatch("1", ["Mesa 12"])).toBe(true);
        expect(floorMatch("1", ["Mesa 21"])).toBe(false);
        expect(floorMatch("12", ["12"])).toBe(true);
        expect(floorMatch("13", ["Mesa 12"])).toBe(false);
    });

    it("finds a numbered check by its number, with or without the #", () => {
        expect(floorMatch("7", [], 7)).toBe(true);
        expect(floorMatch("#7", [], 7)).toBe(true);
        expect(floorMatch("8", [], 7)).toBe(false);
    });

    it("finds a check by its name, case and accents ignored", () => {
        expect(floorMatch("jose", ["José Ruiz"])).toBe(true);
        expect(floorMatch("RUIZ", [null, "José Ruiz"])).toBe(true);
        expect(floorMatch("ana", ["José Ruiz"])).toBe(false);
    });

    it("needs every word typed", () => {
        expect(floorMatch("terraza 3", ["Terraza 3"])).toBe(true);
        expect(floorMatch("terraza 4", ["Terraza 3"])).toBe(false);
    });

    it("finds a table by its customer and a check by its number, label, delivery or customer", () => {
        expect(tableFound("4", { name: "Mesa 4" }, undefined)).toBe(true);
        expect(tableFound("lopez", { name: "Mesa 4" }, { customer: { name: "Ana López" } })).toBe(true);
        expect(tableFound("lopez", { name: "Mesa 4" }, { customer: null })).toBe(false);
        const check = { label: "Barra 2", pickupNo: null, delivery: null, customer: null };
        expect(checkFound("barra", check)).toBe(true);
        expect(checkFound("2", check)).toBe(true);
        expect(checkFound("#15", { ...check, label: "", pickupNo: 15 })).toBe(true);
        expect(checkFound("pedro", { ...check, delivery: { name: "Pedro" } })).toBe(true);
        expect(checkFound("pedro", check)).toBe(false);
    });
});
