/**
 * The captive portal's schemas: the setting, the codes, the guest's own input and
 * the voucher batch. The same schemas run in the dialog and on the server.
 */

import { describe, expect, it } from "vitest";
import { networkSchema } from "@/lib/router/equipment/networks";
import {
    codeSchema,
    formatCode,
    normalizeContact,
    normalizeName,
    portalSchema,
    portalSubmitSchema,
    voucherBatchSchema
} from "@/lib/router/portal/schema";

const REF = { r: "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11", n: "guest1" };

describe("the portal setting", () => {
    it("fills the defaults for a minimal setting", () => {
        expect(portalSchema.parse({ mode: "both" })).toEqual({
            mode: "both",
            access: "anyone",
            terms: "",
            sessionMinutes: 1440,
            retentionDays: 30
        });
    });

    it("refuses an unknown mode and out-of-range numbers", () => {
        expect(portalSchema.safeParse({ mode: "open" }).success).toBe(false);
        expect(portalSchema.safeParse({ mode: "both", sessionMinutes: 1 }).success).toBe(false);
        expect(portalSchema.safeParse({ mode: "both", retentionDays: 0 }).success).toBe(false);
        expect(portalSchema.safeParse({ mode: "both", retentionDays: 366 }).success).toBe(false);
        expect(portalSchema.safeParse({ mode: "both", terms: "x".repeat(4001) }).success).toBe(
            false
        );
    });

    it("rides on a network that has DHCP and a Polaris address, and no other", () => {
        const base = {
            id: "guest1",
            name: "Guests",
            vlan: 20,
            cidr: "10.99.20.0/24",
            gateway: "10.99.20.1",
            dhcp: true,
            role: "guest",
            internet: true,
            accessPorts: [],
            wifi: null,
            polarisReach: true,
            portal: { mode: "voucher" }
        };
        expect(networkSchema.safeParse(base).success).toBe(true);
        const issues = (extra: object) =>
            networkSchema.safeParse({ ...base, ...extra }).error?.issues.map((one) => one.message);
        expect(issues({ polarisReach: false })).toContain("portalNeedsLeg");
        expect(issues({ dhcp: false })).toContain("portalNeedsDhcp");
        expect(issues({ homeAutomation: true })).toContain("portalNotHere");
    });

    it("is off for a network that never had one", () => {
        const network = networkSchema.parse({
            id: "a",
            name: "Home",
            vlan: 10,
            cidr: "10.99.10.0/24",
            gateway: "10.99.10.1",
            dhcp: true,
            role: "trusted",
            internet: true,
            accessPorts: [],
            wifi: null
        });
        expect(network.portal).toBeNull();
    });
});

describe("codes", () => {
    it("ignores case, spaces and dashes", () => {
        expect(codeSchema.parse(" abcde-fghjk ")).toBe("ABCDEFGHJK");
        expect(formatCode("ABCDEFGHJK")).toBe("ABCDE-FGHJK");
    });

    it("refuses letters and digits the alphabet leaves out, and a wrong length", () => {
        for (const bad of ["ABCDE-FGHJ0", "ABCDE-FGHJI", "ABCDEFGHJ", "ABCDEFGHJKL", ""])
            expect(codeSchema.safeParse(bad).success).toBe(false);
    });
});

describe("a guest's own input", () => {
    it("stores a name capitalized and a contact in one form", () => {
        expect(normalizeName("  marIA   de la o ")).toBe("Maria De La O");
        expect(normalizeContact(" Ana@Example.COM ")).toEqual({
            kind: "email",
            value: "ana@example.com"
        });
        expect(normalizeContact("+34 600 000 000")).toEqual({
            kind: "phone",
            value: "+34600000000"
        });
    });

    it("accepts a registration with a name and an email or phone", () => {
        const email = portalSubmitSchema.parse({
            ...REF,
            action: "register",
            name: "ana lopez",
            contact: "ANA@example.com",
            accept: "on"
        });
        expect(email).toMatchObject({ name: "Ana Lopez", contact: { kind: "email" } });
        expect(
            portalSubmitSchema.safeParse({
                ...REF,
                action: "register",
                name: "Ana",
                contact: "(555) 010-0100"
            }).success
        ).toBe(true);
    });

    it("refuses an empty or malformed name and contact", () => {
        const register = (name: string, contact: string) =>
            portalSubmitSchema.safeParse({ ...REF, action: "register", name, contact }).success;
        expect(register("", "a@b.co")).toBe(false);
        expect(register("A", "a@b.co")).toBe(false);
        expect(register("Ana", "not-an-email@")).toBe(false);
        expect(register("Ana", "12345")).toBe(false);
        expect(register("Ana\u0000", "a@b.co")).toBe(false);
    });

    it("checks the network reference and the action", () => {
        expect(
            portalSubmitSchema.safeParse({ action: "voucher", code: "ABCDEFGHJK" }).success
        ).toBe(false);
        expect(
            portalSubmitSchema.safeParse({
                ...REF,
                n: "../x",
                action: "voucher",
                code: "ABCDEFGHJK"
            }).success
        ).toBe(false);
        expect(portalSubmitSchema.safeParse({ ...REF, action: "other" }).success).toBe(false);
    });

    it("keeps only a well-formed MAC and an http(s) destination", () => {
        const dropped = portalSubmitSchema.parse({
            ...REF,
            action: "voucher",
            code: "abcdefghjk",
            mac: "aa-bb-cc-00-11-22",
            dst: "javascript:alert(1)"
        });
        expect(dropped).toMatchObject({ mac: "AA:BB:CC:00:11:22", dst: "" });
        const kept = portalSubmitSchema.parse({
            ...REF,
            action: "voucher",
            code: "abcdefghjk",
            mac: "garbage",
            dst: "http://example.com/a?b=1"
        });
        expect(kept).toMatchObject({ mac: "", dst: "http://example.com/a?b=1" });
    });
});

describe("a voucher batch", () => {
    const batch = { ...REF, count: 5, limitMinutes: 60, limitMegabytes: null, validDays: 7 };

    it("accepts a batch and defaults the label", () => {
        expect(voucherBatchSchema.parse(batch).label).toBe("");
    });

    it("bounds the count, the limits and the validity", () => {
        for (const bad of [
            { count: 0 },
            { count: 201 },
            { limitMinutes: 0 },
            { limitMegabytes: -1 },
            { validDays: 0 },
            { validDays: 36_501 },
            { limitMinutes: 71_582_789 },
            { label: "x".repeat(41) }
        ])
            expect(voucherBatchSchema.safeParse({ ...batch, ...bad }).success).toBe(false);
    });
});
