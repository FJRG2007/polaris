/**
 * An automation's areas are read against every device at its place, however
 * large the place: the scope pages through them by id instead of stopping at
 * the first thousand, which left every device past it out of "all lights in
 * the hall" without a word.
 */

import { describe, expect, it, vi } from "vitest";

type Row = { id: string; [key: string]: unknown };
type Args = { where: { installedAppId: string; placeId: string; id?: { gt: string } }; take: number };

const table = vi.hoisted(() => ({ devices: [] as Row[], rooms: [] as Row[], reads: [] as Args[] }));

function page(rows: Row[], args: Args): Row[] {
    table.reads.push(args);
    const after = args.where.id?.gt;
    return rows.filter((row) => after === undefined || row.id > after).slice(0, args.take);
}

vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        placeDevice: { findMany: async (args: Args) => page(table.devices, args) },
        placeRoom: { findMany: async (args: Args) => page(table.rooms, args) }
    }
}));

const { targetScope } = await import("../../../../places/src/lib/automation-scope");

const id = (prefix: string, n: number) => `${prefix}${String(n).padStart(6, "0")}`;

describe("the devices an automation's areas are read against", () => {
    it("are every device at the place, past any one page", async () => {
        table.devices = Array.from({ length: 2_500 }, (_, n) => ({
            id: id("d", n),
            kind: "light",
            controllable: true,
            roomId: n % 2 ? "r1" : null,
            switchSettings: null,
            labels: [{ labelId: "hall" }]
        }));
        table.rooms = Array.from({ length: 1_200 }, (_, n) => ({ id: id("r", n), floorId: null }));
        table.reads.length = 0;

        const scope = await targetScope("app", "home");

        expect(scope.devices).toHaveLength(2_500);
        expect(new Set(scope.devices.map((device) => device.id)).size).toBe(2_500);
        expect(scope.devices.at(-1)).toMatchObject({ id: id("d", 2_499), labelIds: ["hall"] });
        expect(scope.rooms).toHaveLength(1_200);
        expect(scope.rooms[0]).toEqual({ id: id("r", 0), floorId: "" });
        // Every read stays at the place it was asked about.
        for (const read of table.reads) expect(read.where).toMatchObject({ installedAppId: "app", placeId: "home" });
    });

    it("is one read for a place smaller than a page", async () => {
        table.devices = [{ id: "d1", kind: "plug", controllable: true, roomId: null, switchSettings: null, labels: [] }];
        table.rooms = [];
        table.reads.length = 0;

        const scope = await targetScope("app", "home");

        expect(scope.devices.map((device) => device.id)).toEqual(["d1"]);
        expect(table.reads).toHaveLength(2);
    });
});
