/**
 * The venue scenarios a real hospitality business runs into: a room that is a
 * bar next to a dining room, a terrace open only in summer (or across the new
 * year), a whole room booked for a private event, happy hour at the bar only,
 * two venues of one business numbering on separate series, and a room moved
 * to a venue of its own or two venues merged - where what goes along is what
 * served only those rooms, and what stops it is named.
 */

import { describe, expect, it } from "vitest";
import * as scenarios from "@polaris-app/hospitality/src/model/venue-scenarios";
import {
    otherVenues,
    worksAt,
    worksAtVenue
} from "@polaris-app/hospitality/src/model/staff-venues";
import { openOrderInput } from "@polaris-app/hospitality/src/model/order-schemas";
import { areaInput } from "@polaris-app/hospitality/src/model/pricing-schemas";
import {
    withRoomBookings,
    reservationInput
} from "@polaris-app/hospitality/src/model/reservations";
import {
    applyPromotions,
    type Promotion,
    type PromoLine
} from "@polaris-app/hospitality/src/model/promotions";

const u = (n: number) => `0196f1d2-0000-7000-8000-${String(n).padStart(12, "0")}`;
const VENUE = u(1);
const DINING = u(11);
const TERRACE = u(12);
const BAR = u(13);
const AREA_TERRACE = u(21);
const AREA_BAR = u(22);

function source(over: Partial<scenarios.MoveSource> = {}): scenarios.MoveSource {
    return {
        venueId: VENUE,
        rooms: [
            {
                id: DINING,
                name: "Dining",
                areaId: null,
                tables: [
                    { id: u(101), name: "1" },
                    { id: u(102), name: "2" }
                ]
            },
            {
                id: TERRACE,
                name: "Terrace",
                areaId: AREA_TERRACE,
                tables: [
                    { id: u(111), name: "T1" },
                    { id: u(112), name: "T2" },
                    { id: u(113), name: "T3" }
                ]
            },
            { id: BAR, name: "Bar", areaId: AREA_BAR, tables: [{ id: u(121), name: "B1" }] }
        ],
        areas: [
            { id: AREA_TERRACE, name: "Terrace", ownTill: true },
            { id: AREA_BAR, name: "Bar", ownTill: false }
        ],
        stations: [
            { id: u(201), key: "kitchen", name: "", kind: "kitchen", areaId: null, roomIds: [] },
            {
                id: u(202),
                key: "terrace-bar",
                name: "Terrace bar",
                kind: "bar",
                areaId: null,
                roomIds: [TERRACE]
            },
            {
                id: u(203),
                key: "bar",
                name: "",
                kind: "bar",
                areaId: null,
                roomIds: [TERRACE, BAR]
            },
            {
                id: u(204),
                key: "grill",
                name: "Grill",
                kind: "other",
                areaId: AREA_TERRACE,
                roomIds: []
            }
        ],
        staff: [
            { id: u(301), name: "Ana", areaIds: [AREA_TERRACE], onClock: false },
            { id: u(302), name: "Luis", areaIds: [], onClock: false },
            { id: u(303), name: "Eva", areaIds: [AREA_TERRACE, AREA_BAR], onClock: false }
        ],
        devices: [
            {
                id: u(401),
                name: "Terrace PDA",
                areaIds: [AREA_TERRACE],
                stationId: null,
                staffId: u(301)
            },
            { id: u(402), name: "Grill screen", areaIds: [], stationId: u(204), staffId: null },
            { id: u(403), name: "Till", areaIds: [], stationId: null, staffId: null }
        ],
        liveTableIds: [],
        openTillAreaIds: [],
        bookings: [
            { id: u(501), tableId: u(111), roomId: null },
            { id: u(502), tableId: u(101), roomId: null },
            { id: u(503), tableId: null, roomId: TERRACE }
        ],
        routings: [
            { id: u(601), areaId: AREA_TERRACE, stationId: u(204) },
            { id: u(602), areaId: AREA_TERRACE, stationId: u(201) }
        ],
        ...over
    };
}

describe("a room that becomes its own venue", () => {
    it("takes its area, the stations and people that served only it, and its bookings", () => {
        const plan = scenarios.planMove(source(), { kind: "new" }, { roomIds: [TERRACE] });
        expect(plan.roomIds).toEqual([TERRACE]);
        expect(plan.tableCount).toBe(3);
        expect(plan.areaIds).toEqual([AREA_TERRACE]);
        // Its own bar and the area's grill go; the kitchen (every room) and the bar it shares stay.
        expect([...plan.stationIds].sort()).toEqual([u(202), u(204)].sort());
        expect(plan.stationsStaying).toEqual([{ id: u(203), name: "bar", reason: "shared" }]);
        expect(plan.suggestedStaffIds).toEqual([u(301)]);
        expect(plan.staff.map((p) => p.id)).toEqual([u(301)]);
        expect([...plan.suggestedDeviceIds].sort()).toEqual([u(401), u(402)].sort());
        expect([...plan.bookingIds].sort()).toEqual([u(501), u(503)].sort());
        // The area's routing to its grill goes along; the one to the kitchen that stays does not.
        expect(plan.routingIds).toEqual([u(601)]);
        expect(plan.merge).toBe(false);
        expect(plan.blockers).toEqual([]);
        expect(plan.roomAreas).toEqual({ [TERRACE]: AREA_TERRACE });
    });

    it("leaves an area behind when one of its rooms stays, and the room arrives with none", () => {
        const two = source({
            rooms: [
                ...source().rooms,
                { id: u(14), name: "Terrace 2", areaId: AREA_TERRACE, tables: [] }
            ]
        });
        const plan = scenarios.planMove(two, { kind: "new" }, { roomIds: [TERRACE] });
        expect(plan.areaIds).toEqual([]);
        expect(plan.roomAreas[TERRACE]).toBe(AREA_TERRACE);
        expect(plan.stationIds).toEqual([u(202)]);
    });

    it("is stopped by a check still open, the area's till still open, or a person at work who goes", () => {
        const plan = scenarios.planMove(
            source({
                liveTableIds: [u(112)],
                openTillAreaIds: [AREA_TERRACE],
                staff: [{ id: u(301), name: "Ana", areaIds: [AREA_TERRACE], onClock: true }]
            }),
            { kind: "new" },
            { roomIds: [TERRACE] }
        );
        expect(plan.blockers).toEqual([
            { kind: "liveCheck", room: "Terrace", table: "T2" },
            { kind: "openTill", area: "Terrace" },
            { kind: "onClock", name: "Ana" }
        ]);
        // Leaving that person here clears their part.
        const without = scenarios.planMove(
            source({
                staff: [{ id: u(301), name: "Ana", areaIds: [AREA_TERRACE], onClock: true }]
            }),
            { kind: "new" },
            { roomIds: [TERRACE], staffIds: [] }
        );
        expect(without.blockers).toEqual([]);
    });

    it("keeps a station whose name the other venue already uses", () => {
        const plan = scenarios.planMove(
            source(),
            { kind: "existing", venueId: u(2), stationKeys: ["terrace-bar"] },
            { roomIds: [TERRACE] }
        );
        expect(plan.stationIds).toEqual([u(204)]);
        expect(plan.stationsStaying).toContainEqual({
            id: u(202),
            name: "Terrace bar",
            reason: "keyTaken"
        });
    });

    it("merges two venues when every room moves into one that exists, taking everyone along", () => {
        const plan = scenarios.planMove(
            source(),
            { kind: "existing", venueId: u(2), stationKeys: ["kitchen"] },
            { roomIds: [DINING, TERRACE, BAR] }
        );
        expect(plan.merge).toBe(true);
        expect([...plan.areaIds].sort()).toEqual([AREA_TERRACE, AREA_BAR].sort());
        expect(plan.suggestedStaffIds).toHaveLength(3);
        expect(plan.suggestedDeviceIds).toHaveLength(3);
        // The other venue's kitchen takes over; this one's stays with the venue's history.
        expect(plan.stationsStaying).toEqual([{ id: u(201), name: "kitchen", reason: "keyTaken" }]);
    });

    it("ignores rooms and people of other venues in the choice", () => {
        const plan = scenarios.planMove(
            source(),
            { kind: "new" },
            { roomIds: [TERRACE, u(999)], staffIds: [u(301), u(998)] }
        );
        expect(plan.roomIds).toEqual([TERRACE]);
        expect(plan.staff.map((p) => p.id)).toEqual([u(301)]);
    });

    it("keeps a person's areas to the ones that went", () => {
        expect(scenarios.movedAreas([AREA_TERRACE, AREA_BAR], { areaIds: [AREA_TERRACE] })).toEqual(
            [AREA_TERRACE]
        );
    });

    it("reads a stored plan back, and nothing from a damaged one", () => {
        const plan = scenarios.planMove(source(), { kind: "new" }, { roomIds: [TERRACE] });
        expect(scenarios.readPlan(JSON.parse(JSON.stringify(plan)))).toEqual(plan);
        expect(scenarios.readPlan({ roomIds: "x" })).toBeNull();
        expect(scenarios.readPlan(null)).toBeNull();
    });

    it("validates the move: a new venue needs a name and both series", () => {
        const base = { venueId: VENUE, roomIds: [TERRACE], id: u(700) };
        expect(
            scenarios.moveInput.safeParse({
                ...base,
                target: {
                    kind: "new",
                    venue: { name: "Terraza", ticketPrefix: "tt", invoicePrefix: "ft" }
                }
            }).success
        ).toBe(true);
        expect(
            scenarios.moveInput.safeParse({
                ...base,
                target: { kind: "new", venue: { name: " ", ticketPrefix: "T", invoicePrefix: "F" } }
            }).success
        ).toBe(false);
        expect(
            scenarios.moveInput.safeParse({
                ...base,
                target: {
                    kind: "new",
                    venue: { name: "X", ticketPrefix: "T-1", invoicePrefix: "F" }
                }
            }).success
        ).toBe(false);
        expect(
            scenarios.moveInput.safeParse({
                ...base,
                roomIds: [],
                target: { kind: "existing", venueId: u(2) }
            }).success
        ).toBe(false);
        expect(
            scenarios.moveInput.safeParse({ ...base, target: { kind: "elsewhere" } }).success
        ).toBe(false);
    });
});

describe("numbering series of one business", () => {
    const venue = (id: string, taxId: string, ticketPrefix: string, invoicePrefix: string) => ({
        id,
        taxId,
        ticketPrefix,
        invoicePrefix
    });

    it("refuses a series another venue with the same tax id uses, however the id is typed", () => {
        expect(
            scenarios.seriesClash(venue(u(1), "B-12345678", "T", "F"), [
                venue(u(2), "b12345678", "T", "G")
            ])
        ).toBe("T");
        expect(
            scenarios.seriesClash(venue(u(1), "B12345678", "A", "G"), [
                venue(u(2), "B12345678", "T", "G")
            ])
        ).toBe("G");
        // A rectifying series is its own: "FR" of one is taken by a ticket series "FR" of another.
        expect(
            scenarios.seriesClash(venue(u(1), "B12345678", "FR", "X"), [
                venue(u(2), "B12345678", "T", "F")
            ])
        ).toBe("FR");
    });

    it("lets other businesses and venues without a tax id number as they like", () => {
        expect(
            scenarios.seriesClash(venue(u(1), "B12345678", "T", "F"), [
                venue(u(2), "A87654321", "T", "F")
            ])
        ).toBeNull();
        expect(
            scenarios.seriesClash(venue(u(1), "", "T", "F"), [venue(u(2), "", "T", "F")])
        ).toBeNull();
        expect(
            scenarios.seriesClash(venue(u(1), "B12345678", "T", "F"), [
                venue(u(1), "B12345678", "T", "F")
            ])
        ).toBeNull();
    });
});

describe("rooms that serve their own way", () => {
    it("frees a bar's paid table at once and keeps a dining room's to clean, whatever the venue does", () => {
        expect(scenarios.cleansAfterPaying(false, "")).toBe(true);
        expect(scenarios.cleansAfterPaying(true, "")).toBe(false);
        expect(scenarios.cleansAfterPaying(false, "counter")).toBe(false);
        expect(scenarios.cleansAfterPaying(true, "table")).toBe(true);
        expect(scenarios.cleansAfterPaying(null, null)).toBe(true);
    });

    it("opens a terrace only in its season, also across the new year", () => {
        expect(scenarios.inSeason("06-01", "09-30", "07-15")).toBe(true);
        expect(scenarios.inSeason("06-01", "09-30", "10-01")).toBe(false);
        expect(scenarios.inSeason("11-15", "02-28", "01-10")).toBe(true);
        expect(scenarios.inSeason("11-15", "02-28", "03-01")).toBe(false);
        expect(scenarios.inSeason(null, null, "03-01")).toBe(true);
        expect(
            scenarios.roomOpen({ closed: true, seasonFrom: null, seasonTo: null }, "07-01")
        ).toBe(false);
    });

    it("keeps a closed room on the floor while a check is open there, and only then", () => {
        const rooms = [
            {
                id: "dining",
                closed: false,
                seasonFrom: null,
                seasonTo: null,
                tables: [{ id: "1" }]
            },
            {
                id: "terrace",
                closed: false,
                seasonFrom: "06-01",
                seasonTo: "09-30",
                tables: [{ id: "t1" }]
            },
            { id: "events", closed: true, seasonFrom: null, seasonTo: null, tables: [{ id: "e1" }] }
        ];
        expect(scenarios.floorRooms(rooms, new Set(), "11-20").map((r) => r.id)).toEqual([
            "dining"
        ]);
        expect(scenarios.floorRooms(rooms, new Set(["e1"]), "11-20").map((r) => r.id)).toEqual([
            "dining",
            "events"
        ]);
        expect(scenarios.floorRooms(rooms, new Set(), "07-04").map((r) => r.id)).toEqual([
            "dining",
            "terrace"
        ]);
    });

    it("counts the night for the day before until the venue's day ends", () => {
        // 01:00 in Madrid on Oct 1 (summer time, UTC+2) is still Sep 30's service when the day ends at 06:00.
        const at = Date.UTC(2026, 8, 30, 23, 0);
        expect(scenarios.businessMonthDay(at, "Europe/Madrid", 360)).toBe("09-30");
        expect(scenarios.businessMonthDay(at, "Europe/Madrid", 0)).toBe("10-01");
    });

    it("takes a season only with both days, and only real days", () => {
        const base = { venueId: VENUE, roomId: TERRACE, service: "counter", closed: false };
        expect(
            scenarios.roomSettingsInput.safeParse({
                ...base,
                seasonFrom: "06-01",
                seasonTo: "09-30"
            }).success
        ).toBe(true);
        expect(
            scenarios.roomSettingsInput.safeParse({ ...base, seasonFrom: "06-01", seasonTo: null })
                .success
        ).toBe(false);
        expect(
            scenarios.roomSettingsInput.safeParse({
                ...base,
                seasonFrom: "02-30",
                seasonTo: "09-30"
            }).success
        ).toBe(false);
        expect(
            scenarios.roomSettingsInput.safeParse({ ...base, service: "takeaway" }).success
        ).toBe(false);
        expect(scenarios.isMonthDay("02-29")).toBe(true);
        expect(scenarios.isMonthDay("13-01")).toBe(false);
    });
});

describe("a whole room booked for a private event", () => {
    it("holds every table of the room, and a table booking holds its own", () => {
        const rooms = [{ id: TERRACE, tables: [{ id: u(111) }, { id: u(112) }] }];
        const held = withRoomBookings(
            [
                { id: "a", tableId: null, roomId: TERRACE },
                { id: "b", tableId: u(101), roomId: null },
                { id: "c", tableId: null, roomId: u(999) }
            ],
            rooms
        );
        expect(held.map((b) => [b.id, b.tableId])).toEqual([
            ["a", u(111)],
            ["a", u(112)],
            ["b", u(101)]
        ]);
    });

    it("books a room or a table, never both, and never from the waitlist", () => {
        const base = {
            id: u(800),
            venueId: VENUE,
            kind: "booking",
            name: "boda garcía",
            partySize: 60,
            at: "2026-12-20T20:00:00.000Z"
        };
        expect(reservationInput.safeParse({ ...base, roomId: TERRACE }).success).toBe(true);
        expect(
            reservationInput.safeParse({ ...base, roomId: TERRACE, tableId: u(111) }).success
        ).toBe(false);
        expect(
            reservationInput.safeParse({
                ...base,
                kind: "waitlist",
                at: null,
                quotedMinutes: 20,
                roomId: TERRACE
            }).success
        ).toBe(false);
    });
});

describe("happy hour in one area", () => {
    const promo: Promotion = {
        id: u(900),
        name: "Happy hour",
        kind: "percent",
        value: 5_000,
        buy: 0,
        pay: 0,
        productIds: [],
        categoryIds: [],
        slots: [],
        days: [],
        fromMinute: null,
        toMinute: null,
        startsOn: null,
        endsOn: null,
        channels: [],
        code: null,
        manual: false,
        active: true,
        position: 0,
        areaIds: [AREA_BAR]
    };
    const lines: PromoLine[] = [
        {
            id: "l1",
            productId: u(950),
            categoryId: null,
            unitPrice: 300,
            quantity: 2,
            orderedAt: Date.UTC(2026, 5, 1, 18)
        }
    ];

    it("runs at the bar and nowhere else", () => {
        expect(
            applyPromotions(lines, [promo], {
                channel: "dineIn",
                zone: "UTC",
                areaId: AREA_BAR
            }).lines.get("l1")?.off
        ).toBe(300);
        expect(
            applyPromotions(lines, [promo], {
                channel: "dineIn",
                zone: "UTC",
                areaId: AREA_TERRACE
            }).lines.size
        ).toBe(0);
        expect(
            applyPromotions(lines, [promo], { channel: "dineIn", zone: "UTC", areaId: null }).lines
                .size
        ).toBe(0);
    });

    it("runs everywhere when it names no area, as every offer did before", () => {
        const everywhere = { ...promo, areaIds: [] };
        expect(
            applyPromotions(lines, [everywhere], {
                channel: "dineIn",
                zone: "UTC",
                areaId: null
            }).lines.get("l1")?.off
        ).toBe(300);
        const { areaIds: _gone, ...older } = promo;
        expect(
            applyPromotions(lines, [older], { channel: "dineIn", zone: "UTC" }).lines.get("l1")?.off
        ).toBe(300);
    });
});

describe("one person at several venues", () => {
    it("finds them at their own venue and at the others they work at", () => {
        expect(worksAt(VENUE)).toEqual({
            OR: [{ venueId: VENUE }, { alsoVenueIds: { has: VENUE } }]
        });
        expect(worksAtVenue({ venueId: VENUE, alsoVenueIds: [u(2)] }, u(2))).toBe(true);
        expect(worksAtVenue({ venueId: VENUE, alsoVenueIds: [] }, u(2))).toBe(false);
        // A profile from before keeps working at its own venue only.
        expect(worksAtVenue({ venueId: VENUE }, VENUE)).toBe(true);
        expect(otherVenues(VENUE, [u(2), VENUE, u(2), u(3)])).toEqual([u(2), u(3)]);
    });
});

describe("a delivery-only brand", () => {
    it("is a check with no table, and an area with no rooms", () => {
        const open = { id: u(1000), venueId: VENUE, takeaway: true };
        expect(openOrderInput.safeParse({ ...open, tableId: null, areaId: AREA_BAR }).success).toBe(
            true
        );
        expect(
            openOrderInput.safeParse({ ...open, tableId: u(101), areaId: AREA_BAR }).success
        ).toBe(false);
        // A device queued before brands sends none.
        expect(openOrderInput.safeParse({ ...open, tableId: null }).success).toBe(true);
        expect(
            areaInput.safeParse({ venueId: VENUE, name: "Burger Lab", brand: true }).success
        ).toBe(true);
        expect(
            areaInput.safeParse({
                venueId: VENUE,
                name: "Burger Lab",
                brand: true,
                roomIds: [TERRACE]
            }).success
        ).toBe(false);
        // An older editor that says nothing of brands leaves the switch as it is.
        expect(areaInput.parse({ venueId: VENUE, name: "Terrace" }).brand).toBeUndefined();
    });
});
