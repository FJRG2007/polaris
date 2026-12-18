/**
 * The pure decisions behind following a device by its MAC: which spellings are
 * one hardware address, which sighting of a MAC is where the device is now, and
 * how often a quiet device is looked for.
 */

import { describe, expect, it } from "vitest";
import {
    REDISCOVER_EVERY_MS,
    canonicalMac,
    mayRediscover,
    movedNoticeFresh,
    pickNewAddress,
    sameMac
} from "@polaris-app/places/src/lib/address-follow";

const MAC = "AA:BB:CC:00:11:22";

describe("MAC normalization", () => {
    it("writes every spelling as upper-case colon pairs", () => {
        for (const spelling of [
            "aa:bb:cc:00:11:22",
            "AA-BB-CC-00-11-22",
            "aabb.cc00.1122",
            "aabbcc001122"
        ])
            expect(canonicalMac(spelling)).toBe(MAC);
    });

    it("refuses what is not twelve hex digits", () => {
        for (const bad of [
            "",
            "   ",
            null,
            undefined,
            "aa:bb:cc",
            "zz:bb:cc:00:11:22",
            "10.0.0.1"
        ])
            expect(canonicalMac(bad)).toBeNull();
    });

    it("compares spellings, never a missing MAC", () => {
        expect(sameMac("aa-bb-cc-00-11-22", MAC)).toBe(true);
        expect(sameMac("aa-bb-cc-00-11-23", MAC)).toBe(false);
        expect(sameMac(null, null)).toBe(false);
    });
});

describe("picking the new address", () => {
    const seen = (address: string, answers = true, mac = MAC) => ({ address, mac, answers });

    it("takes the address its MAC answers on, in another spelling", () => {
        expect(
            pickNewAddress("192.168.1.20", MAC, [seen("10.77.0.102", true, "aabbcc001122")])
        ).toBe("10.77.0.102");
    });

    it("leaves it alone when the MAC is unknown", () => {
        expect(pickNewAddress("192.168.1.20", null, [seen("10.77.0.102")])).toBeNull();
        expect(pickNewAddress("192.168.1.20", "nonsense", [seen("10.77.0.102")])).toBeNull();
    });

    it("never answers with the address it already has", () => {
        expect(pickNewAddress("10.77.0.102", MAC, [seen(" 10.77.0.102 ")])).toBeNull();
    });

    it("ignores an address that does not answer or carries another MAC", () => {
        expect(pickNewAddress("192.168.1.20", MAC, [seen("10.77.0.5", false)])).toBeNull();
        expect(
            pickNewAddress("192.168.1.20", MAC, [seen("10.77.0.5", true, "AA:BB:CC:00:11:23")])
        ).toBeNull();
    });

    it("takes only IPv4 addresses, and the first good one in the order given", () => {
        expect(
            pickNewAddress("192.168.1.20", MAC, [
                seen("fe80::1"),
                seen("camera.local"),
                seen("10.77.0.9", false),
                seen("10.77.0.10"),
                seen("10.77.0.11")
            ])
        ).toBe("10.77.0.10");
    });
});

describe("how often a quiet device is looked for", () => {
    it("looks for one never looked for, and not again within the window", () => {
        expect(mayRediscover(undefined, 1000)).toBe(true);
        expect(mayRediscover(1000, 1000 + REDISCOVER_EVERY_MS - 1)).toBe(false);
        expect(mayRediscover(1000, 1000 + REDISCOVER_EVERY_MS)).toBe(true);
    });
});

describe("the moved notice", () => {
    const now = Date.parse("2026-12-18T12:00:00Z");

    it("shows for a week, then goes", () => {
        expect(movedNoticeFresh("2026-12-17T12:00:00Z", now)).toBe(true);
        expect(movedNoticeFresh("2026-12-01T12:00:00Z", now)).toBe(false);
    });

    it("shows nothing for no date, a bad one or one in the future", () => {
        expect(movedNoticeFresh(null, now)).toBe(false);
        expect(movedNoticeFresh("not a date", now)).toBe(false);
        expect(movedNoticeFresh("2026-12-19T12:00:00Z", now)).toBe(false);
    });
});
