/** Voucher lifecycle and the rate limits that keep a code from being guessed. */

import { describe, expect, it } from "vitest";
import {
    CODE_ALPHABET,
    CODE_LENGTH,
    codeSchema,
    voucherBatchSchema
} from "@/lib/router/portal/schema";
import {
    attemptLimits,
    newCode,
    redeemable,
    slotVouchers,
    voucherBatch,
    voucherStatus
} from "@/lib/router/portal/vouchers";

const NOW = new Date("2030-01-10T12:00:00Z");
const row = (extra: object = {}) => ({
    expiresAt: new Date("2030-01-17T12:00:00Z"),
    firstUsedAt: null,
    revokedAt: null,
    ...extra
});

describe("a voucher's state", () => {
    it("is unused until it is entered, then used", () => {
        expect(voucherStatus(row(), NOW)).toBe("unused");
        expect(voucherStatus(row({ firstUsedAt: NOW }), NOW)).toBe("used");
    });

    it("expires at its validity, used or not, and is not redeemable then", () => {
        const late = new Date("2030-01-17T12:00:00Z");
        expect(voucherStatus(row(), late)).toBe("expired");
        expect(voucherStatus(row({ firstUsedAt: NOW }), late)).toBe("expired");
        expect(redeemable(row(), late)).toBe(false);
        expect(redeemable(row({ firstUsedAt: NOW }), NOW)).toBe(true);
    });

    it("is revoked whatever else is true, and never redeemable again", () => {
        const revoked = row({ revokedAt: NOW, firstUsedAt: NOW });
        expect(voucherStatus(revoked, NOW)).toBe("revoked");
        expect(voucherStatus({ ...revoked, expiresAt: new Date(0) }, NOW)).toBe("revoked");
        expect(redeemable(revoked, NOW)).toBe(false);
    });
});

describe("issuing a batch", () => {
    const input = voucherBatchSchema.parse({
        r: "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11",
        n: "guest1",
        count: 50,
        limitMinutes: 120,
        limitMegabytes: 500,
        validDays: 3,
        label: "Room 12"
    });

    it("makes distinct codes that the portal's own schema accepts", () => {
        const rows = voucherBatch(input, NOW);
        expect(rows).toHaveLength(50);
        expect(new Set(rows.map((one) => one.code)).size).toBe(50);
        for (const one of rows) {
            expect(one.code).toHaveLength(CODE_LENGTH);
            expect([...one.code].every((char) => CODE_ALPHABET.includes(char))).toBe(true);
            expect(codeSchema.safeParse(one.code).success).toBe(true);
        }
    });

    it("gives every row the limits, the label and one expiry", () => {
        const rows = voucherBatch(input, NOW);
        expect(rows[0]).toMatchObject({
            networkId: "guest1",
            label: "Room 12",
            limitMinutes: 120,
            limitMegabytes: 500
        });
        expect(rows[0]!.expiresAt.toISOString()).toBe("2030-01-13T12:00:00.000Z");
    });

    it("draws again when two codes collide", () => {
        let call = 0;
        const rows = voucherBatch({ ...input, count: 2 }, NOW, () =>
            call++ < 2 ? "AAAAAAAAAA" : "BBBBBBBBBB"
        );
        expect(rows.map((one) => one.code)).toEqual(["AAAAAAAAAA", "BBBBBBBBBB"]);
    });

    it("draws from the whole alphabet", () => {
        const seen = new Set<string>();
        for (let index = 0; index < 300; index += 1) for (const char of newCode()) seen.add(char);
        expect(seen.size).toBe(CODE_ALPHABET.length);
    });
});

describe("guessing a code", () => {
    const ref = { r: "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11", n: "guest1" };

    it("counts per address and per network, with the address the tighter", () => {
        const [address, network] = attemptLimits("voucher", "10.99.20.50", ref);
        expect(address!.key).toContain("10.99.20.50");
        expect(network!.key).toContain(ref.n);
        expect(address!.limit).toBeLessThan(network!.limit);
        expect(address!.limit).toBeLessThanOrEqual(10);
    });

    it("keeps registration and codes in separate counters", () => {
        const keys = [
            ...attemptLimits("voucher", "10.99.20.50", ref),
            ...attemptLimits("register", "10.99.20.50", ref)
        ].map((one) => one.key);
        expect(new Set(keys).size).toBe(4);
    });
});

describe("a code that starts later", () => {
    const ref = { r: "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11", n: "guest1" };
    const batch = (extra: object = {}) =>
        voucherBatchSchema.parse({
            ...ref,
            count: 2,
            limitMinutes: null,
            limitMegabytes: null,
            validDays: 3,
            ...extra
        });

    it("cannot be entered before its start, then works until its end", () => {
        const later = row({ startsAt: new Date("2030-01-12T12:00:00Z") });
        expect(voucherStatus(later, NOW)).toBe("scheduled");
        expect(redeemable(later, NOW)).toBe(false);
        const open = new Date("2030-01-13T00:00:00Z");
        expect(voucherStatus(later, open)).toBe("unused");
        expect(redeemable(later, open)).toBe(true);
        expect(voucherStatus(row({ startsAt: null }), NOW)).toBe("unused");
        expect(voucherStatus({ ...later, revokedAt: NOW }, NOW)).toBe("revoked");
    });

    it("counts its days from the start, and a start in the past is no start at all", () => {
        const [future] = voucherBatch(batch({ startsAt: "2030-01-12T12:00:00.000Z" }), NOW);
        expect(future!.startsAt?.toISOString()).toBe("2030-01-12T12:00:00.000Z");
        expect(future!.expiresAt.toISOString()).toBe("2030-01-15T12:00:00.000Z");
        const [past] = voucherBatch(batch({ startsAt: "2030-01-01T00:00:00.000Z" }), NOW);
        expect(past!.startsAt).toBeNull();
        expect(past!.expiresAt.toISOString()).toBe("2030-01-13T12:00:00.000Z");
        expect(voucherBatchSchema.safeParse({ ...batch(), startsAt: "next friday" }).success).toBe(false);
    });
});

describe("codes made from a source's time slots", () => {
    const ref = { r: "0b8f2b1e-6a31-4d1f-a0a4-5d6f9d3b7c11", n: "guest1" };
    const slot = (id: string, start: string, end: string) => ({ id, label: `Slot ${id}`, start, end });
    let next = 0;
    const make = () => `CODE${next++}`;

    it("makes one per slot that has not ended, for exactly its start and end", () => {
        const rows = slotVouchers(
            ref,
            "venues",
            [
                slot("a", "2030-01-12T14:00:00Z", "2030-01-12T16:00:00Z"),
                slot("b", "2030-01-10T10:00:00Z", "2030-01-10T14:00:00Z"),
                slot("c", "2030-01-01T10:00:00Z", "2030-01-02T10:00:00Z"),
                slot("d", "2030-01-12T16:00:00Z", "2030-01-12T14:00:00Z")
            ],
            new Set(),
            NOW,
            make
        );
        expect(rows.map((one) => one.sourceRef)).toEqual(["venues:a", "venues:b"]);
        expect(rows[0]!.startsAt?.toISOString()).toBe("2030-01-12T14:00:00.000Z");
        expect(rows[0]!.expiresAt.toISOString()).toBe("2030-01-12T16:00:00.000Z");
        // Already under way: it works now.
        expect(rows[1]!.startsAt).toBeNull();
        expect(new Set(rows.map((one) => one.code)).size).toBe(2);
    });

    it("makes none again for a slot it already made", () => {
        const rows = slotVouchers(
            ref,
            "venues",
            [slot("a", "2030-01-12T14:00:00Z", "2030-01-12T16:00:00Z")],
            new Set(["venues:a"]),
            NOW,
            make
        );
        expect(rows).toEqual([]);
    });
});
