/**
 * Device roles are least privilege: a waiter's handheld never reaches the
 * kitchen, a kitchen screen takes no payment, the customer screen only shows.
 * Rows linked before roles existed read as the role they already were, and
 * an unknown value reads as the narrowest role, never a wider one. And the
 * lists each screen and the server read never contradict each other.
 */

import { describe, expect, it } from "vitest";
import { carryHref, readCarry } from "@polaris-app/hospitality/src/model/device-carry";
import { capabilitiesOf, DEVICE_ROLES, deviceRole, roleAllows, worksOf } from "@polaris-app/hospitality/src/model/device-roles";

const WORK_NEEDS = { till: "till", service: "service", kitchen: "kitchen", pass: "pass", calling: "board", delivery: "pickup", reservations: "reservations", display: "display", clock: "clock", kiosk: "kiosk" } as const;

describe("hospitality device roles", () => {
    it("keeps a handheld out of the kitchen, paid checks and bookings (BUG-0107)", () => {
        expect(roleAllows("handheld", "service")).toBe(true);
        expect(roleAllows("handheld", "pay")).toBe(true);
        for (const cap of ["kitchen", "checks", "reservations", "display", "displayPush"] as const) expect(roleAllows("handheld", cap)).toBe(false);
        expect(worksOf("handheld")).toEqual(["service", "clock"]);
    });

    it("gives the register to the till and keeps it off the handheld", () => {
        expect(roleAllows("pos", "till")).toBe(true);
        expect(worksOf("pos")[0]).toBe("till");
        for (const role of ["handheld", "kds", "customer", "kiosk"] as const) expect(roleAllows(role, "till")).toBe(false);
    });

    it("keeps the kitchen screen to tickets and the customer screen to showing", () => {
        expect(roleAllows("kds", "kitchen")).toBe(true);
        expect(roleAllows("kds", "pay")).toBe(false);
        expect(roleAllows("kds", "service")).toBe(false);
        expect(capabilitiesOf("customer")).toEqual(["display", "board"]);
    });

    it("puts the pass on the kitchen screen and the bar terminal, never on a handheld or the guest's screen", () => {
        expect(worksOf("kds")).toEqual(["kitchen", "pass", "calling", "clock"]);
        expect(worksOf("pos")).toContain("pass");
        expect(roleAllows("handheld", "pass")).toBe(false);
        expect(roleAllows("customer", "pass")).toBe(false);
        // Messages go between the floor and the stations; the guest's screen sends none.
        for (const role of ["handheld", "pos", "kds"] as const) expect(roleAllows(role, "messages")).toBe(true);
        expect(roleAllows("customer", "messages")).toBe(false);
    });

    it("makes every staff device a time clock, and never the guest's screen", () => {
        for (const role of ["handheld", "pos", "kds"] as const) {
            expect(roleAllows(role, "clock")).toBe(true);
            expect(worksOf(role)).toContain("clock");
        }
        expect(roleAllows("customer", "clock")).toBe(false);
        expect(worksOf("customer")).not.toContain("clock");
    });

    it("opens only screens the role may read", () => {
        for (const role of DEVICE_ROLES) {
            expect(worksOf(role).length).toBeGreaterThan(0);
            for (const work of worksOf(role)) expect(roleAllows(role, WORK_NEEDS[work])).toBe(true);
        }
    });

    it("reads rows from before roles as what they were, and junk as the narrowest", () => {
        expect(deviceRole("terminal")).toBe("pos");
        expect(deviceRole("display")).toBe("kds");
        expect(deviceRole("kds")).toBe("kds");
        expect(deviceRole("admin")).toBe("handheld");
        expect(deviceRole(null)).toBe("handheld");
    });
});

describe("hospitality device carry", () => {
    it("rides in the fragment and reads back only a well-formed secret", () => {
        const secret = "A".repeat(43);
        const href = carryHref("https://192.168.1.5", secret);
        expect(href).toBe(`https://192.168.1.5/hospitality-link#carry=${secret}`);
        expect(readCarry(new URL(href).hash)).toBe(secret);
        expect(readCarry("#carry=short")).toBeNull();
        expect(readCarry("#carry=<script>alert(1)</script>aaaaaaaaaaaaaaaa")).toBeNull();
        expect(readCarry("")).toBeNull();
    });
});
