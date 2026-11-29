/**
 * The host stand's rules: the form's normalizer and schema, which booking
 * holds a table and when, the waitlist clock and quote, late bookings, the
 * list's order, and which tables a party is offered.
 */

import { describe, expect, it } from "vitest";
import * as rules from "@polaris-app/hospitality/src/model/reservations";

const ID = "0196f1d2-0000-7000-8000-0000000000a1";
const VENUE = "0196f1d2-0000-7000-8000-0000000000d1";
const TABLE = "0196f1d2-0000-7000-8000-0000000000e1";
const NOW = Date.parse("2029-01-13T20:00:00.000Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

function view(over: Partial<rules.ReservationView>): rules.ReservationView {
    return { id: ID, kind: "booking", status: "booked", name: "Ana", phone: "", partySize: 2, note: "", at: at(0), tableId: TABLE, quotedMinutes: null, createdAt: at(-60), seatedAt: null, orderId: null, ...over };
}

describe("reservation input", () => {
    it("normalizes the name, phone and note before checking them", () => {
        const parsed = rules.reservationInput.parse({ id: ID, venueId: VENUE, kind: "booking", name: "  ana   de la  rosa ", phone: " +34 600-11 22 33 ", partySize: 4, note: " terrace ", at: at(30) });
        expect(parsed.name).toBe("Ana De La Rosa");
        expect(parsed.phone).toBe("+34600112233");
        expect(parsed.note).toBe("terrace");
        expect(parsed.tableId).toBeNull();
    });

    it("keeps capitals typed inside a word", () => {
        expect(rules.normalizeGuest({ name: "mcDonald" }).name).toBe("McDonald");
    });

    it("needs a time for a booking and a quote for the waitlist", () => {
        const base = { id: ID, venueId: VENUE, name: "Ana", partySize: 2 };
        expect(rules.reservationInput.safeParse({ ...base, kind: "booking" }).success).toBe(false);
        expect(rules.reservationInput.safeParse({ ...base, kind: "waitlist" }).success).toBe(false);
        expect(rules.reservationInput.safeParse({ ...base, kind: "waitlist", quotedMinutes: 15 }).success).toBe(true);
    });

    it("refuses an empty name, no guests, and a phone that is not one", () => {
        const base = { id: ID, venueId: VENUE, kind: "waitlist", quotedMinutes: 10 };
        expect(rules.reservationInput.safeParse({ ...base, name: "   ", partySize: 2 }).success).toBe(false);
        expect(rules.reservationInput.safeParse({ ...base, name: "Ana", partySize: 0 }).success).toBe(false);
        expect(rules.reservationInput.safeParse({ ...base, name: "Ana", partySize: 2, phone: "12" }).success).toBe(false);
        expect(rules.reservationInput.safeParse({ ...base, name: "Ana", partySize: 2, phone: "6+00" }).success).toBe(false);
    });
});

describe("held tables", () => {
    it("holds a table from 90 minutes before the time until 30 after", () => {
        expect(rules.heldTables([view({ at: at(91) })], NOW).size).toBe(0);
        expect(rules.heldTables([view({ at: at(90) })], NOW).get(TABLE)?.name).toBe("Ana");
        expect(rules.heldTables([view({ at: at(-30) })], NOW).size).toBe(1);
        expect(rules.heldTables([view({ at: at(-31) })], NOW).size).toBe(0);
    });

    it("only for a booking still booked, with a table; the earliest wins", () => {
        expect(rules.heldTables([view({ status: "seated" }), view({ tableId: null })], NOW).size).toBe(0);
        const held = rules.heldTables([view({ id: "b", name: "Late", at: at(60) }), view({ id: "a", name: "Soon", at: at(10) })], NOW);
        expect(held.get(TABLE)?.id).toBe("a");
    });
});

describe("waitlist", () => {
    it("counts the wait from joining and against the quote", () => {
        expect(rules.waitClock({ createdAt: at(-12), quotedMinutes: 15 }, NOW)).toEqual({ waited: 12, left: 3, over: false });
        expect(rules.waitClock({ createdAt: at(-20), quotedMinutes: 15 }, NOW)).toEqual({ waited: 20, left: -5, over: true });
        expect(rules.waitClock({ createdAt: at(-5), quotedMinutes: null }, NOW)).toEqual({ waited: 5, left: null, over: false });
    });

    it("suggests ten minutes a party, rounded up to a choice, at most an hour", () => {
        expect(rules.suggestedQuote(0)).toBe(10);
        expect(rules.suggestedQuote(1)).toBe(20);
        expect(rules.suggestedQuote(3)).toBe(45);
        expect(rules.suggestedQuote(20)).toBe(60);
    });
});

describe("stand", () => {
    it("calls a booking late fifteen minutes after its time", () => {
        expect(rules.isLate(view({ at: at(-15) }), NOW)).toBe(false);
        expect(rules.isLate(view({ at: at(-16) }), NOW)).toBe(true);
        expect(rules.isLate(view({ at: at(-60), status: "seated" }), NOW)).toBe(false);
    });

    it("puts open parties first, by time, then the rest", () => {
        const list = rules.standOrder([
            view({ id: "done", status: "cancelled", at: at(-100) }),
            view({ id: "late", at: at(60) }),
            view({ id: "wait", kind: "waitlist", status: "waiting", at: null, createdAt: at(-5) }),
            view({ id: "soon", at: at(10) })
        ]);
        expect(list.map((r) => r.id)).toEqual(["wait", "soon", "late", "done"]);
    });

    it("offers free tables not held for others, those that fit first, smallest first", () => {
        const tables = [
            { id: "big", seats: 8 },
            { id: "two", seats: 2 },
            { id: "four", seats: 4 },
            { id: "busy", seats: 4 },
            { id: TABLE, seats: 4 }
        ];
        const held = rules.heldTables([view({ id: "other" })], NOW);
        expect(rules.tablesFor(tables, 3, new Set(["busy"]), held, null).map((t) => t.id)).toEqual(["four", "big", "two"]);
        // The party the table is held for is offered it.
        expect(rules.tablesFor(tables, 3, new Set(["busy"]), held, "other").map((t) => t.id)).toEqual(["four", TABLE, "big", "two"]);
    });
});
