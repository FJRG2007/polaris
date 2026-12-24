/**
 * The portal's "who can get in" and "time online": defaults and old settings,
 * no limit, an exact length without the old thirty-day cap, the new submit
 * shapes, and what RouterOS is told for a user with no end.
 */

import { describe, expect, it } from "vitest";
import { digits, joinMinutes, splitMinutes } from "@/lib/router/portal/duration";
import { hotspotUser, portalRecords, rosDuration } from "@/lib/router/portal/hotspot";
import {
    MAX_ROUTER_MINUTES,
    MAX_VALID_DAYS,
    portalSchema,
    accountSubmitSchema,
    voucherBatchSchema
} from "@/lib/router/portal/schema";

const ref = { r: "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11", n: "guest1" };

describe("who can get in", () => {
    it("defaults to anyone, so a setting saved before the choice is unchanged", () => {
        const old = portalSchema.parse({
            mode: "both",
            terms: "",
            sessionMinutes: 1440,
            retentionDays: 30
        });
        expect(old).toEqual({
            mode: "both",
            access: "anyone",
            terms: "",
            sessionMinutes: 1440,
            retentionDays: 30
        });
    });

    it("accepts accounts and nothing else", () => {
        expect(portalSchema.parse({ mode: "both", access: "accounts" }).access).toBe("accounts");
        expect(portalSchema.safeParse({ mode: "both", access: "everyone" }).success).toBe(false);
    });
});

describe("time online", () => {
    it("keeps every old value, and adds no limit as null", () => {
        expect(portalSchema.parse({ mode: "register", sessionMinutes: 43200 }).sessionMinutes).toBe(43200);
        expect(portalSchema.parse({ mode: "register", sessionMinutes: null }).sessionMinutes).toBeNull();
    });

    it("still defaults to a day when nothing is said", () => {
        expect(portalSchema.parse({ mode: "register" }).sessionMinutes).toBe(1440);
    });

    it("takes an exact length past thirty days, up to what the router can count", () => {
        for (const minutes of [43201, 60 * 24 * 365, MAX_ROUTER_MINUTES])
            expect(portalSchema.safeParse({ mode: "register", sessionMinutes: minutes }).success).toBe(true);
        for (const minutes of [4, 0, -5, 1.5, MAX_ROUTER_MINUTES + 1])
            expect(portalSchema.safeParse({ mode: "register", sessionMinutes: minutes }).success).toBe(false);
    });

    it("lifts the same cap from a code's time and validity", () => {
        const batch = { ...ref, count: 1, limitMegabytes: null, validDays: 400, label: "" };
        expect(voucherBatchSchema.safeParse({ ...batch, limitMinutes: 600_000 }).success).toBe(true);
        expect(voucherBatchSchema.safeParse({ ...batch, limitMinutes: null }).success).toBe(true);
        expect(voucherBatchSchema.safeParse({ ...batch, limitMinutes: 60, validDays: MAX_VALID_DAYS }).success).toBe(true);
        expect(voucherBatchSchema.safeParse({ ...batch, limitMinutes: 60, validDays: 0 }).success).toBe(false);
    });
});

describe("what RouterOS is told", () => {
    const spec = {
        name: "g-1",
        password: "x",
        server: "polaris-guest1",
        limitMegabytes: null,
        comment: "polaris-portal:g:1"
    };

    it("leaves the uptime limit off a user with no end", () => {
        expect(hotspotUser({ ...spec, limitMinutes: null })).not.toHaveProperty("limit-uptime");
        expect(hotspotUser({ ...spec, limitMinutes: 90 })).toMatchObject({ "limit-uptime": "1h30m" });
    });

    it("writes a long length as days", () => {
        expect(rosDuration(60 * 24 * 90)).toBe("90d");
        expect(hotspotUser({ ...spec, limitMinutes: 60 * 24 * 365 })["limit-uptime"]).toBe("365d");
    });

    it("keeps the time limit off the hotspot profile, which never carried one", () => {
        const records = portalRecords({ id: "guest1", gateway: "10.99.20.1", leg: "10.99.20.2" }, "vlan20");
        const profile = records.find((one) => one.menu === "/ip/hotspot/profile")!;
        expect(Object.keys(profile.fields).join(" ")).not.toMatch(/timeout|uptime/);
    });
});

describe("what the sign-in page posts", () => {
    it("normalizes the email of an account sign-in and keeps the password as typed", () => {
        const parsed = accountSubmitSchema.parse({
            ticket: "t",
            action: "account",
            email: "  Ana@Example.COM ",
            password: "  Pass Word  "
        });
        expect(parsed).toMatchObject({ email: "ana@example.com", password: "  Pass Word  " });
    });

    it("refuses an empty password, a bad email and a bad second code", () => {
        const account = { ticket: "t", action: "account", email: "ana@example.com", password: "x" };
        expect(accountSubmitSchema.safeParse({ ...account, password: "" }).success).toBe(false);
        expect(accountSubmitSchema.safeParse({ ...account, email: "ana" }).success).toBe(false);
        const step = { ticket: "t", action: "account-code", challenge: "u.1.m", code: "123 456" };
        expect(accountSubmitSchema.parse(step)).toMatchObject({ code: "123456" });
        expect(accountSubmitSchema.safeParse({ ...step, code: "12" }).success).toBe(false);
        expect(accountSubmitSchema.safeParse({ ...step, challenge: "" }).success).toBe(false);
    });
});

describe("lengths as typed", () => {
    it("splits and joins days, hours and minutes", () => {
        expect(splitMinutes(1440 * 2 + 90)).toEqual({ d: 2, h: 1, m: 30 });
        expect(joinMinutes({ d: 2, h: 1, m: 30 })).toBe(1440 * 2 + 90);
        expect(splitMinutes(-4)).toEqual({ d: 0, h: 0, m: 0 });
    });

    it("reads a box as a whole number and nothing else", () => {
        expect(digits("1a2")).toBe(12);
        expect(digits("")).toBe(0);
        expect(digits("9999999999999")).toBe(999999999);
    });
});

describe("devices per code", () => {
    const batch = {
        r: "00000000-0000-4000-8000-000000000000",
        n: "guest1",
        count: 1,
        limitMinutes: null,
        limitMegabytes: null,
        validDays: 1
    };

    it("is one unless said otherwise, and a positive whole number", () => {
        expect(voucherBatchSchema.parse(batch).devices).toBe(1);
        for (const devices of [0, 1.5, 100_000])
            expect(voucherBatchSchema.safeParse({ ...batch, devices }).success).toBe(false);
        expect(voucherBatchSchema.parse({ ...batch, devices: 25 }).devices).toBe(25);
    });
});
