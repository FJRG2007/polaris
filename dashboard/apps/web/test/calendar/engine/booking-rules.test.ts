/**
 * Booking pages, the rules beyond hours: a date range, closed days, weekly and
 * monthly caps, seats, and the visitor's own zone across a clock change.
 */

import { describe, expect, it } from "vitest";
import * as engine from "@polaris-app/calendar/src/engine";

const ZONE = "Europe/Madrid";

const weekdays = (ranges: engine.HoursRange[]): engine.WorkingHours => ({
    "0": [],
    "1": ranges,
    "2": ranges,
    "3": ranges,
    "4": ranges,
    "5": ranges,
    "6": []
});

function input(change: Partial<engine.BookingInput> = {}): engine.BookingInput {
    return {
        durationMinutes: 60,
        slotMinutes: 60,
        bufferBefore: 0,
        bufferAfter: 0,
        noticeMinutes: 0,
        maxPerDay: null,
        horizonDays: 365,
        timezone: ZONE,
        availability: { weekly: weekdays([{ from: "09:00", to: "11:00" }]), overrides: {} },
        busy: [],
        bookings: [],
        now: new Date("2026-06-01T00:00:00Z"),
        from: new Date("2026-06-01T00:00:00Z"),
        to: new Date("2026-06-13T00:00:00Z"),
        ...change
    };
}

const days = (slots: { start: Date }[]) => [
    ...new Set(slots.map((slot) => engine.localDate(slot.start, ZONE)))
];

const at = (wall: string) =>
    engine.wallToInstant(engine.parseWall(wall), ZONE);

const booked = (wall: string, minutes = 60) => {
    const start = at(wall);
    return { start, end: new Date(start.getTime() + minutes * 60_000) };
};

describe("bookingSlots rules", () => {
    it("opens only between the first and last date", () => {
        expect(
            days(engine.bookingSlots(input({ firstDate: "2026-06-03", lastDate: "2026-06-04" })))
        ).toEqual(["2026-06-03", "2026-06-04"]);
    });

    it("offers nothing on excluded date ranges", () => {
        const slots = engine.bookingSlots(
            input({ excluded: [{ from: "2026-06-02", to: "2026-06-04" }] })
        );
        expect(days(slots)).toEqual([
            "2026-06-01",
            "2026-06-05",
            "2026-06-08",
            "2026-06-09",
            "2026-06-10",
            "2026-06-11",
            "2026-06-12"
        ]);
    });

    it("closes the rest of a week once its cap is reached", () => {
        const slots = engine.bookingSlots(
            input({
                maxPerWeek: 2,
                bookings: [booked("2026-06-01T09:00:00"), booked("2026-06-02T10:00:00")]
            })
        );
        // Monday 1 to Sunday 7 is full; the next week is open again.
        expect(days(slots)[0]).toBe("2026-06-08");
    });

    it("closes the rest of a month once its cap is reached", () => {
        const slots = engine.bookingSlots(
            input({
                maxPerMonth: 1,
                from: new Date("2026-06-29T00:00:00Z"),
                to: new Date("2026-07-02T00:00:00Z"),
                now: new Date("2026-06-29T00:00:00Z"),
                bookings: [booked("2026-06-29T09:00:00")]
            })
        );
        expect(days(slots)).toEqual(["2026-07-01"]);
    });

    it("keeps a seated slot offered until it is full, without counting it twice", () => {
        const window = {
            from: new Date("2026-06-01T00:00:00Z"),
            to: new Date("2026-06-02T00:00:00Z")
        };
        const one = engine.bookingSlots(
            input({ ...window, seats: 2, maxPerDay: 1, bookings: [booked("2026-06-01T09:00:00")] })
        );
        // The meeting at 09:00 still has a seat; 10:00 would be a second
        // meeting on a day capped at one.
        expect(one.map((slot) => slot.start.toISOString())).toEqual([
            at("2026-06-01T09:00:00").toISOString()
        ]);
        const two = engine.bookingSlots(
            input({
                ...window,
                seats: 2,
                bookings: [booked("2026-06-01T09:00:00"), booked("2026-06-01T09:00:00")]
            })
        );
        expect(two.map((slot) => slot.start.toISOString())).toEqual([
            at("2026-06-01T10:00:00").toISOString()
        ]);
    });

    it("a single-seat slot disappears once booked", () => {
        const slots = engine.bookingSlots(
            input({
                from: new Date("2026-06-01T00:00:00Z"),
                to: new Date("2026-06-02T00:00:00Z"),
                bookings: [booked("2026-06-01T09:00:00")]
            })
        );
        expect(slots.map((slot) => slot.start.toISOString())).toEqual([
            at("2026-06-01T10:00:00").toISOString()
        ]);
    });

    it("weekOf answers the Monday of the week", () => {
        expect(engine.weekOf("2026-06-07")).toBe("2026-06-01");
        expect(engine.weekOf("2026-06-08")).toBe("2026-06-08");
    });
});

describe("a host in Madrid, a visitor in New York", () => {
    // The US moves its clocks on 8 March 2026, Europe on 29 March: for three
    // weeks the two are five hours apart instead of six.
    const mondays = engine.bookingSlots(
        input({
            availability: {
                weekly: { ...weekdays([]), "1": [{ from: "09:00", to: "10:00" }] },
                overrides: {}
            },
            now: new Date("2026-02-28T00:00:00Z"),
            from: new Date("2026-03-01T00:00:00Z"),
            to: new Date("2026-04-01T00:00:00Z")
        })
    );
    const wall = (instant: Date, zone: string) =>
        engine.formatWall(engine.instantToWall(instant, zone)).slice(0, 16);

    it("keeps the host's hour on the host's clock", () => {
        expect(mondays.map((slot) => wall(slot.start, ZONE))).toEqual([
            "2026-03-02T09:00",
            "2026-03-09T09:00",
            "2026-03-16T09:00",
            "2026-03-23T09:00",
            "2026-03-30T09:00"
        ]);
    });

    it("shows the visitor the same instants on their clock", () => {
        expect(mondays.map((slot) => wall(slot.start, "America/New_York"))).toEqual([
            "2026-03-02T03:00",
            "2026-03-09T04:00",
            "2026-03-16T04:00",
            "2026-03-23T04:00",
            "2026-03-30T03:00"
        ]);
    });
});
