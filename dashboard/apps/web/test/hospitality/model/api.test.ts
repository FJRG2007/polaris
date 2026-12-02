/**
 * The REST API's pure rules: a cursor reads back only what this API wrote, a
 * page hands back `take` rows and a cursor only when there is more, `take` is
 * held to its cap, a refusal maps to the status a caller can act on, and a
 * customer's contact data leaves only with their consent.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as api from "@polaris-app/hospitality/src/model/api";

const A = "0196f1d2-0000-7000-8000-0000000000a1";
const B = "0196f1d2-0000-7000-8000-0000000000b1";

describe("cursors", () => {
    it("round-trips what was encoded, checked against its schema", () => {
        const cursor = api.encodeCursor({ t: "2026-11-30T10:00:00.000Z", i: A });
        expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
        expect(api.decodeCursor(cursor, api.timeCursor)).toEqual({ t: "2026-11-30T10:00:00.000Z", i: A });
    });

    it("reads anything else as no cursor", () => {
        expect(api.decodeCursor("not a cursor!", api.timeCursor)).toBeNull();
        expect(api.decodeCursor(api.encodeCursor({ t: "yesterday", i: A }), api.timeCursor)).toBeNull();
        expect(api.decodeCursor(Buffer.from("{oops").toString("base64url"), api.timeCursor)).toBeNull();
        expect(api.decodeCursor("A".repeat(600), z.string())).toBeNull();
    });

    it("fails validation for a cursor it did not write, and is null when absent", () => {
        const field = z.object({ cursor: api.cursorParam(api.uuid) });
        expect(field.parse({}).cursor).toBeNull();
        expect(field.parse({ cursor: api.encodeCursor(A) }).cursor).toBe(A);
        expect(field.safeParse({ cursor: "zzz" }).success).toBe(false);
    });
});

describe("pages", () => {
    it("hands back take rows and a cursor after the last one when there is more", () => {
        const page = api.pageOf([{ id: A }, { id: B }, { id: "c" }], 2, (r) => r.id, (r) => r.id);
        expect(page.data).toEqual([A, B]);
        expect(api.decodeCursor(page.nextCursor ?? "", z.string())).toBe(B);
    });

    it("has no next cursor on the last page", () => {
        expect(api.pageOf([{ id: A }], 2, (r) => r.id, (r) => r.id).nextCursor).toBeNull();
    });

    it("holds take to 1..max, with the default when absent", () => {
        const take = api.takeParam(100);
        expect(take.parse(undefined)).toBe(api.PAGE_DEFAULT);
        expect(take.parse("100")).toBe(100);
        expect(take.safeParse("101").success).toBe(false);
        expect(take.safeParse("0").success).toBe(false);
        expect(take.safeParse("2.5").success).toBe(false);
        expect(api.takeParam().safeParse(String(api.PAGE_MAX + 1)).success).toBe(false);
    });

    it("keeps the first of a repeated query name", () => {
        expect(api.queryOf(new URL("https://x.test/?take=5&take=500&venueId=a"))).toEqual({ take: "5", venueId: "a" });
    });
});

describe("refusals", () => {
    it("answers what does not exist with not_found", () => {
        for (const key of ["orders.gone", "stock.itemGone", "orders.tableGone", "customers.gone", "stock.noVenue"]) expect(api.refusalCode(key)).toBe("not_found");
    });

    it("answers what moved since with conflict, anything else as refused", () => {
        expect(api.refusalCode("prices.moved")).toBe("conflict");
        expect(api.refusalCode("reservations.closed")).toBe("conflict");
        expect(api.refusalCode("till.noShift")).toBe("refused");
        expect(api.API_ERRORS[api.refusalCode("till.noShift")]).toBe(422);
    });
});

describe("customers", () => {
    const facts = { id: A, name: "Ana", phone: "+34600112233", email: "ana@example.test", marketingConsent: true, consentAt: "2026-01-01T00:00:00.000Z", balance: 12, visits: 3, spend: 4500, lastVisit: "2026-11-01T21:00:00.000Z" };

    it("hands over contact data and spend of a customer who consented", () => {
        expect(api.customerForApi(facts)).toEqual({
            id: A,
            name: "Ana",
            marketingConsent: true,
            consentAt: facts.consentAt,
            phone: facts.phone,
            email: facts.email,
            visits: 3,
            spend: 4500,
            lastVisit: facts.lastVisit,
            loyaltyBalance: 12
        });
    });

    it("hands over only the id and name of anyone else", () => {
        expect(api.customerForApi({ ...facts, marketingConsent: false })).toEqual({ id: A, name: "Ana", marketingConsent: false });
    });

    it("never hands over notes or allergies", () => {
        const out = api.customerForApi({ ...facts, note: "VIP", allergies: "nuts" } as api.CustomerFacts) as Record<string, unknown>;
        expect(out.note).toBeUndefined();
        expect(out.allergies).toBeUndefined();
    });
});

describe("stock movements", () => {
    it("names the screen's kinds as an integration does", () => {
        expect(api.API_MOVEMENT_KINDS).toEqual({ purchase: "purchase", adjustment: "adjust", waste: "waste" });
    });
});
