import { describe, expect, it } from "vitest";
import * as page from "@polaris-app/places/src/lib/device-page-query";

const PLACE = "00000000-0000-4000-8000-000000000001";
const ROOM = "00000000-0000-4000-8000-000000000002";
const DEVICE = "00000000-0000-4000-8000-000000000003";

const scope: page.PageScope = {
    placeId: PLACE,
    rooms: [{ id: ROOM, name: "Salón" }],
    favoriteIds: [DEVICE],
    visibleIds: null
};

const ask: page.DevicePageAsk = {
    tab: ROOM,
    kinds: [],
    typed: false,
    query: "",
    accountId: null,
    cursor: null
};

const place = { OR: [{ placeId: PLACE }, { placeId: null }] };

describe("the devices screen's page query", () => {
    it("reads one room of one place", () => {
        expect(page.pageWhere(ask, scope)).toEqual([place, { goneAt: null }, { roomId: ROOM }]);
    });

    it("searches every tab, by name, model, zone and room name without accents", () => {
        const where = page.pageWhere({ ...ask, query: "salon" }, scope);
        expect(where).not.toContainEqual({ roomId: ROOM });
        expect(where.at(-1)).toEqual({
            OR: [
                { name: { contains: "salon", mode: "insensitive" } },
                { model: { contains: "salon", mode: "insensitive" } },
                { zone: { contains: "salon", mode: "insensitive" } },
                { roomId: { in: [ROOM] } }
            ]
        });
    });

    it("keeps a lent reader to what was lent, and narrows to kinds and an account", () => {
        const where = page.pageWhere(
            { ...ask, typed: true, kinds: ["light"], accountId: DEVICE },
            { ...scope, visibleIds: [DEVICE] }
        );
        expect(where).toContainEqual({ id: { in: [DEVICE] } });
        expect(where).toContainEqual({ kind: { in: ["light"] } });
        expect(where).toContainEqual({ accountId: DEVICE });
    });

    it("lists favorites and what is in no room", () => {
        expect(page.pageWhere({ ...ask, tab: "favorites" }, scope)).toContainEqual({
            id: { in: [DEVICE] }
        });
        expect(page.pageWhere({ ...ask, tab: "unassigned" }, scope)).toContainEqual({
            OR: [{ roomId: null }, { roomId: { notIn: [ROOM] } }]
        });
    });

    it("carries a cursor there and back, and refuses anything else", () => {
        for (const cursor of [{ arranged: 60 }, { group: 2, after: DEVICE }]) {
            const written = page.writeCursor(cursor);
            expect(page.devicePageSchema.shape.cursor.safeParse(written).success).toBe(true);
            expect(page.parseCursor(written)).toEqual(cursor);
        }
        expect(page.parseCursor(null)).toEqual({ arranged: 0 });
        expect(page.devicePageSchema.shape.cursor.safeParse("g:1:; drop").success).toBe(false);
    });
});
