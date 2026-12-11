/**
 * The note of a call just left: what it hides, for how long, and how it is
 * withdrawn when the seat could not be given back (BUG-0193).
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import * as departures from "@/app/(app)/chat/call-departures";
import { leaveSeat } from "@/app/(app)/chat/call-seat";

const ME = "user-me";
const ANA = "user-ana";
const CALL = { meetingId: "meeting-a", channelId: "room-a" };
const people = [
    { id: "1", userId: ME, name: "Me" },
    { id: "2", userId: ANA, name: "Ana" },
    { id: "3", userId: null, name: "Guest" }
];
const gone: departures.Departure[] = [{ ...CALL, userId: ME, at: 1_000 }];

afterEach(() => {
    departures.resetDepartures();
    vi.unstubAllGlobals();
});

describe("withoutDeparted", () => {
    it("drops only the account that left, only from that room", () => {
        expect(departures.withoutDeparted("room-a", people, gone, 1_001).map((p) => p.name)).toEqual([
            "Ana",
            "Guest"
        ]);
        expect(departures.withoutDeparted("room-b", people, gone, 1_001)).toBe(people);
    });

    it("hands back the same list when nobody is taken out, and after the hold", () => {
        const others = people.slice(1);
        expect(departures.withoutDeparted("room-a", others, gone, 1_001)).toBe(others);
        expect(departures.withoutDeparted("room-a", people, gone, 1_000 + departures.DEPARTURE_HOLD_MS)).toBe(people);
    });

    it("covers every room at once", () => {
        const rooms = { "room-a": people, "room-b": people };
        const shown = departures.roomsWithoutDeparted(rooms, gone, 1_001);
        expect(shown["room-a"].map((p) => p.name)).toEqual(["Ana", "Guest"]);
        expect(shown["room-b"]).toBe(people);
        expect(departures.roomsWithoutDeparted(rooms, [], 1_001)).toBe(rooms);
    });
});

describe("liveWithoutDeparted", () => {
    it("takes the reader out of the faces and the count", () => {
        const live = { meetingId: "meeting-a", count: 3, people };
        const shown = departures.liveWithoutDeparted("room-a", live, gone, 1_001);
        expect(shown?.count).toBe(2);
        expect(shown?.people.map((p) => p.name)).toEqual(["Ana", "Guest"]);
    });

    it("never counts fewer than the faces left, when the count already left the reader out", () => {
        const live = { meetingId: "meeting-a", count: 2, people };
        expect(departures.liveWithoutDeparted("room-a", live, gone, 1_001)?.count).toBe(2);
    });

    it("is no call at all once the reader was the only one in it", () => {
        const live = { meetingId: "meeting-a", count: 1, people: [people[0]] };
        expect(departures.liveWithoutDeparted("room-a", live, gone, 1_001)).toBeNull();
    });

    it("leaves a call the reader was not drawn in alone", () => {
        const live = { meetingId: "meeting-a", count: 2, people: people.slice(1) };
        expect(departures.liveWithoutDeparted("room-a", live, gone, 1_001)).toBe(live);
        expect(departures.liveWithoutDeparted("room-a", null, gone, 1_001)).toBeNull();
    });
});

describe("the departure store", () => {
    it("restores the reader when the seat could not be given back", () => {
        departures.markLeft(CALL, ME);
        expect(departures.withoutDeparted("room-a", people, departures.currentDepartures())).not.toBe(people);
        departures.restoreLeft("meeting-a");
        expect(departures.withoutDeparted("room-a", people, departures.currentDepartures())).toBe(people);
    });

    it("a second leave of the same room replaces the first note", () => {
        departures.markLeft(CALL, ME, 1_000);
        departures.markLeft({ ...CALL, meetingId: "meeting-a2" }, ME, 2_000);
        expect(departures.currentDepartures()).toEqual([
            { meetingId: "meeting-a2", channelId: "room-a", userId: ME, at: 2_000 }
        ]);
    });

    it("lapses on its own, and a rejoin clears it at once", () => {
        vi.useFakeTimers();
        try {
            departures.markLeft(CALL, ME);
            expect(departures.currentDepartures()).toHaveLength(1);
            vi.advanceTimersByTime(departures.DEPARTURE_HOLD_MS + 5);
            expect(departures.currentDepartures()).toHaveLength(0);

            departures.markLeft(CALL, ME);
            departures.clearLeft("room-a", ME);
            expect(departures.currentDepartures()).toHaveLength(0);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("leaveSeat", () => {
    it("says whether the server took the seat back", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
        await expect(leaveSeat("meeting-a")).resolves.toBe(true);
        vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 500 })));
        await expect(leaveSeat("meeting-a")).resolves.toBe(false);
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => {
                throw new TypeError("offline");
            })
        );
        await expect(leaveSeat("meeting-a")).resolves.toBe(false);
    });
});
