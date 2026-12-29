/**
 * Bookings from the guest's phone, on the server: a venue's link is made once
 * and is off until a manager turns it on; a booking lands on that venue's
 * list as made online, at the time on the venue's clock, once however many
 * times the page retries; the venue's rules (lead time, horizon, largest
 * party) hold whatever the page sent; an old or another venue's link books
 * nothing. The public route checks every body and limits per address first.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { bookingRefusal, bookingRequestInput, fitsSeats, BOOKING_LEAD_MS, BOOKING_AHEAD_MS } from "@polaris-app/hospitality/src/model/public-booking";

const SUN = "0196f1d2-0000-7000-8000-0000000000a1";
const MOON = "0196f1d2-0000-7000-8000-0000000000a2";
const BOOKING = "0196f1d2-0000-7000-8000-0000000000b1";

interface Venue {
    id: string;
    name: string;
    address: string;
    country: string;
    timeZone: string;
    bookingEnabled: boolean;
    bookingSlug: string | null;
    bookingMaxParty: number;
}
interface Reservation {
    id: string;
    venueId: string;
    source: string;
    at: Date | null;
    name: string;
    phone: string;
    partySize: number;
    status: string;
}

const db = vi.hoisted(() => ({
    venues: [] as Venue[],
    reservations: [] as Reservation[],
    /** The seats of the venue's one room; 0 is a venue with no tables drawn. */
    seats: 0,
    audit: vi.fn(async () => undefined),
    publish: vi.fn(),
    rateLimit: vi.fn(async () => ({ ok: true }))
}));

vi.mock("@polaris/db", () => {
    const prisma = {
        hospitalityVenue: {
            updateMany: vi.fn(async ({ where, data }: { where: { id: string; bookingSlug?: null }; data: Partial<Venue> }) => {
                const row = db.venues.find((v) => v.id === where.id && (!("bookingSlug" in where) || v.bookingSlug === null));
                if (!row) return { count: 0 };
                Object.assign(row, data);
                return { count: 1 };
            }),
            findUnique: vi.fn(async ({ where }: { where: { id?: string; bookingSlug?: string } }) => {
                const row = db.venues.find((v) => (where.id ? v.id === where.id : v.bookingSlug === where.bookingSlug));
                return row ? { ...row } : null;
            })
        },
        hospitalityRoom: {
            findMany: vi.fn(async () => (db.seats ? [{ id: "room", tables: [{ seats: db.seats }] }] : []))
        },
        hospitalityReservation: {
            findMany: vi.fn(async ({ where }: { where: { venueId: string; id: { not: string } } }) =>
                db.reservations.filter((r) => r.venueId === where.venueId && r.id !== where.id.not && ["booked", "seated"].includes(r.status) && r.at)
            ),
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.reservations.find((r) => r.id === where.id) ?? null),
            updateMany: vi.fn(async ({ where, data }: { where: { id: string; status: string }; data: Partial<Reservation> }) => {
                const row = db.reservations.find((r) => r.id === where.id && r.status === where.status);
                if (row) Object.assign(row, data);
                return { count: row ? 1 : 0 };
            }),
            createMany: vi.fn(async ({ data }: { data: Reservation[] }) => {
                let count = 0;
                for (const row of data) {
                    if (db.reservations.some((r) => r.id === row.id)) continue;
                    db.reservations.push({ ...row });
                    count += 1;
                }
                return { count };
            })
        },
        $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>) => run(prisma))
    };
    return { prisma, Prisma: {} };
});
vi.mock("@polaris/app-host", () => ({
    host: {
        domainService: { appBaseUrl: vi.fn(async () => "https://polaris.example.test/") },
        requestContext: { clientIp: vi.fn(async () => "203.0.113.9") },
        rateLimitService: { rateLimit: db.rateLimit }
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));

const lib = await import("@polaris-app/hospitality/src/lib/public-booking");
const route = await import("@polaris-app/hospitality/src/routes/api/hospitality/booking/route");

const manager = { id: "u1", name: "Marta" };
/** 2026-12-04 10:00 in Madrid (UTC+1). */
const NOW = Date.UTC(2026, 11, 4, 9, 0);

function venue(id: string, over: Partial<Venue> = {}): Venue {
    return { id, name: id === SUN ? "Bar Sol" : "Bar Luna", address: "Calle Feria 1, Sevilla", country: "ES", timeZone: "", bookingEnabled: false, bookingSlug: null, bookingMaxParty: 8, ...over };
}
const slugOf = (id: string) => db.venues.find((v) => v.id === id)?.bookingSlug ?? "";
const request = (over: Record<string, unknown> = {}) =>
    bookingRequestInput.parse({ slug: slugOf(SUN), id: BOOKING, name: "  ana   garcía ", phone: "+34 600 11 22 33", partySize: 4, day: "2026-12-05", time: "21:30", note: "", ...over });

beforeEach(() => {
    db.venues = [venue(SUN), venue(MOON)];
    db.reservations = [];
    db.audit.mockClear();
    db.publish.mockClear();
    db.rateLimit.mockReset();
    db.rateLimit.mockImplementation(async () => ({ ok: true }));
});

describe("the booking rules", () => {
    it("refuses the past, too soon, too far and too many, in that order of what the guest can fix", () => {
        expect(bookingRefusal(NOW + 2 * 3_600_000, 4, 8, NOW)).toBeNull();
        expect(bookingRefusal(NOW + 2 * 3_600_000, 9, 8, NOW)).toBe("tooMany");
        expect(bookingRefusal(NOW - 60_000, 2, 8, NOW)).toBe("past");
        expect(bookingRefusal(NOW + BOOKING_LEAD_MS - 1, 2, 8, NOW)).toBe("tooSoon");
        expect(bookingRefusal(NOW + BOOKING_AHEAD_MS + 1, 2, 8, NOW)).toBe("tooFar");
    });

    it("normalizes the name and phone the stand's own way and requires a phone", () => {
        db.venues[0]!.bookingSlug = "A".repeat(24);
        const parsed = request();
        expect(parsed.name).toBe("Ana García");
        expect(parsed.phone).toBe("+34600112233");
        expect(bookingRequestInput.safeParse({ ...parsed, phone: "" }).success).toBe(false);
        expect(bookingRequestInput.safeParse({ ...parsed, time: "25:00" }).success).toBe(false);
        expect(bookingRequestInput.safeParse({ ...parsed, slug: "short" }).success).toBe(false);
    });
});

describe("a venue's booking link", () => {
    it("is made once, off, and books nothing until a manager turns it on", async () => {
        const first = await lib.bookingLink(SUN);
        expect(first).toMatchObject({ enabled: false, maxParty: 8 });
        expect(first.link).toMatch(/^https:\/\/polaris\.example\.test\/hospitality-link\/b\/[A-Za-z0-9_-]{24}$/);
        expect((await lib.bookingLink(SUN)).link).toBe(first.link);
        expect(await lib.readBookingPage(slugOf(SUN), NOW)).toBeNull();
        expect(await lib.submitBooking(request(), NOW)).toEqual({ ok: false, error: "gone" });
        expect(db.reservations).toHaveLength(0);
    });

    it("turns on with the largest party, audits it, and a save that changes nothing writes nothing", async () => {
        await lib.bookingLink(SUN);
        const on = await lib.setBooking({ venueId: SUN, enabled: true, maxParty: 6 }, manager);
        expect(on).toMatchObject({ enabled: true, maxParty: 6 });
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, { venueId: SUN, kind: "booking.public.on", payload: { maxParty: 6 } });
        db.audit.mockClear();
        await lib.setBooking({ venueId: SUN, enabled: true, maxParty: 6 }, manager);
        expect(db.audit).not.toHaveBeenCalled();
        const page = await lib.readBookingPage(slugOf(SUN), NOW);
        expect(page).toEqual({ venue: { name: "Bar Sol", address: "Calle Feria 1, Sevilla" }, maxParty: 6, today: "2026-12-04", lastDay: "2027-02-02" });
    });

    it("stops booking on the old link once it is changed", async () => {
        await lib.bookingLink(SUN);
        await lib.setBooking({ venueId: SUN, enabled: true, maxParty: 8 }, manager);
        const old = slugOf(SUN);
        await lib.changeBookingLink(SUN, manager);
        expect(slugOf(SUN)).not.toBe(old);
        expect(await lib.readBookingPage(old, NOW)).toBeNull();
    });
});

describe("a guest's booking", () => {
    beforeEach(async () => {
        await lib.bookingLink(SUN);
        await lib.setBooking({ venueId: SUN, enabled: true, maxParty: 8 }, manager);
    });

    it("lands on the venue's list as online, at the time on the venue's clock, and tells the stand", async () => {
        const answer = await lib.submitBooking(request(), NOW);
        // 21:30 in Madrid in December is 20:30 UTC.
        expect(answer).toEqual({ ok: true, at: "2026-12-05T20:30:00.000Z" });
        expect(db.reservations).toEqual([expect.objectContaining({ id: BOOKING, venueId: SUN, source: "online", status: "booked", name: "Ana García", phone: "+34600112233", partySize: 4 })]);
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ device: true, venueId: SUN }), expect.objectContaining({ kind: "reservation.online", subjectId: BOOKING }));
        expect(db.publish).toHaveBeenCalledWith(expect.objectContaining({ venueId: SUN, topic: "floor" }));
    });

    it("books once however many times the page retries the same send", async () => {
        await lib.submitBooking(request(), NOW);
        db.publish.mockClear();
        expect(await lib.submitBooking(request(), NOW + 60_000)).toEqual({ ok: true, at: "2026-12-05T20:30:00.000Z" });
        expect(db.reservations).toHaveLength(1);
        expect(db.publish).not.toHaveBeenCalled();
    });

    it("takes a changed resend as the guest's correction, never answering booked at the old time", async () => {
        await lib.submitBooking(request(), NOW);
        expect(await lib.submitBooking({ ...request(), time: "22:00" }, NOW)).toEqual({ ok: true, at: "2026-12-05T21:00:00.000Z" });
        expect(db.reservations).toHaveLength(1);
        expect(db.reservations[0]!.at!.toISOString()).toBe("2026-12-05T21:00:00.000Z");
    });

    it("never answers for another venue's booking id", async () => {
        db.reservations.push({ id: BOOKING, venueId: MOON, source: "staff", at: new Date(NOW), name: "X", phone: "", partySize: 2, status: "booked" });
        expect(await lib.submitBooking(request(), NOW)).toEqual({ ok: false, error: "invalid" });
    });

    it("holds the venue's rules whatever the page let through", async () => {
        expect(await lib.submitBooking(request({ partySize: 9 }), NOW)).toEqual({ ok: false, error: "tooMany" });
        expect(await lib.submitBooking(request({ day: "2026-12-04", time: "10:10" }), NOW)).toEqual({ ok: false, error: "tooSoon" });
        expect(await lib.submitBooking(request({ day: "2026-12-03" }), NOW)).toEqual({ ok: false, error: "past" });
        expect(await lib.submitBooking(request({ day: "2027-06-01" }), NOW)).toEqual({ ok: false, error: "tooFar" });
        expect(db.reservations).toHaveLength(0);
    });
});

describe("the public booking route", () => {
    const post = (body: unknown) => route.POST(new Request("https://polaris.example.test/api/hospitality/booking", { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }));

    beforeEach(async () => {
        await lib.bookingLink(SUN);
        await lib.setBooking({ venueId: SUN, enabled: true, maxParty: 8 }, manager);
    });

    it("refuses a malformed body before reading anything", async () => {
        const answer = await post("{not json");
        expect(answer.status).toBe(400);
        expect(await post({ slug: slugOf(SUN), id: BOOKING, name: "", phone: "1", partySize: 0, day: "x", time: "y" }).then((a) => a.status)).toBe(400);
        expect(db.reservations).toHaveLength(0);
    });

    it("answers 404 for a link that books nothing and 429 past the limit per address", async () => {
        const unknown = await post({ slug: "B".repeat(24), id: BOOKING, name: "Ana", phone: "600112233", partySize: 2, day: "2030-01-01", time: "21:00" });
        expect(unknown.status).toBe(404);
        db.rateLimit.mockImplementationOnce(async () => ({ ok: false }));
        const limited = await post({});
        expect(limited.status).toBe(429);
        expect(limited.headers.get("retry-after")).toBe("60");
    });
});

describe("the venue's seats", () => {
    const at = Date.parse("2026-12-04T13:00:00Z");
    const party = (minutes: number, seats: number) => ({ at: at + minutes * 60_000, seats });

    it("counts who sits at once through the whole sitting, not everybody around it", () => {
        expect(fitsSeats(at, 4, [party(0, 6)], 10)).toBe(true);
        expect(fitsSeats(at, 5, [party(0, 6)], 10)).toBe(false);
        // Arriving while this party still sits.
        expect(fitsSeats(at, 5, [party(90, 6)], 10)).toBe(false);
        // One leaves before the other arrives: never more than six booked at once.
        expect(fitsSeats(at, 4, [party(-60, 6), party(60, 6)], 10)).toBe(true);
        expect(fitsSeats(at, 10, [party(120, 6), party(-120, 6)], 10)).toBe(true);
        // No tables drawn: no capacity to count.
        expect(fitsSeats(at, 40, [party(0, 6)], 0)).toBe(true);
    });

    it("refuses a party the slot has no seats for, and takes it at another time", async () => {
        db.venues.length = 0;
        db.reservations.length = 0;
        db.seats = 6;
        const slug = "abcdefghijklmnopqrstuvwx";
        db.venues.push({ id: SUN, name: "Sun", address: "", country: "ES", timeZone: "Europe/Madrid", bookingEnabled: true, bookingSlug: slug, bookingMaxParty: 8 });
        const now = Date.parse("2026-12-04T09:00:00Z");
        const ask = (id: string, partySize: number, time: string) =>
            lib.submitBooking({ slug, id, name: "Ana", phone: "600000000", partySize, day: "2026-12-04", time, note: "" }, now);
        expect((await ask(BOOKING, 4, "14:00")).ok).toBe(true);
        expect(await ask(MOON, 4, "15:00")).toEqual({ ok: false, error: "full" });
        expect((await ask(MOON, 4, "17:00")).ok).toBe(true);
        // The guest's own booking does not count against its correction.
        expect((await ask(BOOKING, 6, "14:00")).ok).toBe(true);
        db.seats = 0;
    });
});
