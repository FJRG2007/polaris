/**
 * A venue's rooms: a manager adds one (empty or with another room's tables),
 * renames it with the floor's save, puts the rooms in order and deletes one.
 * A room whose table still has an open check is not deleted and the refusal
 * names the table; the last room is never deleted; a linked device cannot
 * touch another venue's rooms; every change is audited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { addRoomInput, deleteRoomInput, orderRoomsInput } from "@polaris-app/hospitality/src/model/room-schemas";

const VENUE = "0196f1d2-0000-7000-8000-00000000c001";
const DINING = "0196f1d2-0000-7000-8000-00000000c011";
const TERRACE = "0196f1d2-0000-7000-8000-00000000c012";
const BAR = "0196f1d2-0000-7000-8000-00000000c013";
const T1 = "0196f1d2-0000-7000-8000-00000000c021";
const T2 = "0196f1d2-0000-7000-8000-00000000c022";

type Room = { id: string; venueId: string; name: string; position: number; tables: { id: string; name: string; x: number; y: number; width: number; height: number; shape: string; seats: number }[] };

const db = vi.hoisted(() => ({
    rooms: [] as Room[],
    /** Open checks, by table id. */
    open: new Set<string>(),
    audit: vi.fn(async () => undefined),
    publish: vi.fn()
}));

vi.mock("@polaris/db", () => {
    const venueRooms = (venueId: string) => db.rooms.filter((r) => r.venueId === venueId);
    const hospitalityRoom = {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => db.rooms.find((r) => r.id === where.id) ?? null),
        findFirst: vi.fn(async ({ where }: { where: { id: string; venueId: string } }) => db.rooms.find((r) => r.id === where.id && r.venueId === where.venueId) ?? null),
        findMany: vi.fn(async ({ where, orderBy }: { where: { venueId: string }; orderBy?: { position: "desc" } }) =>
            [...venueRooms(where.venueId)].sort((a, b) => (orderBy ? b.position - a.position : 0))),
        count: vi.fn(async ({ where }: { where: { venueId: string; id: { not: string } } }) => venueRooms(where.venueId).filter((r) => r.id !== where.id.not).length),
        create: vi.fn(async ({ data }: { data: { id: string; venueId: string; name: string; position: number; tables?: { create: Room["tables"] } } }) => {
            const tables = (data.tables?.create ?? []).map((x, i) => ({ ...x, id: `copy-${i}` }));
            db.rooms.push({ id: data.id, venueId: data.venueId, name: data.name, position: data.position, tables });
            return { id: data.id };
        }),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Room> }) => {
            const room = db.rooms.find((r) => r.id === where.id)!;
            Object.assign(room, data);
            return { id: room.id, venueId: room.venueId };
        }),
        delete: vi.fn(async ({ where }: { where: { id: string } }) => {
            db.rooms = db.rooms.filter((r) => r.id !== where.id);
            return { id: where.id };
        })
    };
    const hospitalityOrder = {
        findFirst: vi.fn(async ({ where }: { where: { tableId: { in: string[] } } }) => {
            const tableId = where.tableId.in.find((id) => db.open.has(id));
            return tableId ? { tableId } : null;
        }),
        count: vi.fn(async () => 0)
    };
    const hospitalityTable = { findMany: vi.fn(async () => []), deleteMany: vi.fn(), update: vi.fn(), create: vi.fn() };
    const tx = { hospitalityRoom, hospitalityOrder, hospitalityTable };
    return {
        Prisma: { DbNull: "DbNull", PrismaClientKnownRequestError: class extends Error {} },
        prisma: {
            ...tx,
            hospitalityVenue: {
                findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (where.id === VENUE ? { id: VENUE } : null)),
                findFirst: vi.fn(async ({ where }: { where: { id: string } }) => (where.id === VENUE ? { id: VENUE } : null))
            },
            $transaction: vi.fn(async (run: ((t: unknown) => Promise<unknown>) | unknown[]) => (typeof run === "function" ? run(tx) : Promise.all(run)))
        }
    };
});
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));

const rooms = await import("@polaris-app/hospitality/src/lib/rooms");
const orders = await import("@polaris-app/hospitality/src/lib/orders");
const manager = { id: "m", name: "Marta" };
const table = (id: string, name: string) => ({ id, name, x: 1, y: 1, width: 2, height: 2, shape: "square", seats: 4 });

describe("hospitality rooms", () => {
    beforeEach(() => {
        db.rooms = [
            { id: DINING, venueId: VENUE, name: "Dining room", position: 0, tables: [table(T1, "1"), table(T2, "2")] },
            { id: TERRACE, venueId: VENUE, name: "Terrace", position: 1, tables: [] }
        ];
        db.open = new Set();
        db.audit.mockClear();
        db.publish.mockClear();
    });

    it("adds an empty room after the last one, once, and audits it", async () => {
        const input = addRoomInput.parse({ venueId: VENUE, id: BAR, name: "  Bar  " });
        expect(input).toMatchObject({ name: "Bar", copyFrom: null });
        await rooms.addRoom(input, manager);
        await rooms.addRoom(input, manager);
        const bar = db.rooms.filter((r) => r.id === BAR);
        expect(bar).toHaveLength(1);
        expect(bar[0]).toMatchObject({ name: "Bar", position: 2, tables: [] });
        expect(db.audit).toHaveBeenCalledTimes(1);
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, expect.objectContaining({ kind: "room.add", subjectId: BAR, venueId: VENUE }));
        expect(db.publish).toHaveBeenCalledWith(expect.objectContaining({ venueId: VENUE, topic: "floor" }));
    });

    it("can start a room with another room's tables", async () => {
        await rooms.addRoom(addRoomInput.parse({ venueId: VENUE, id: BAR, name: "Upstairs", copyFrom: DINING }), manager);
        const added = db.rooms.find((r) => r.id === BAR)!;
        expect(added.tables.map((x) => x.name)).toEqual(["1", "2"]);
        expect(added.tables.map((x) => x.id)).not.toContain(T1);
    });

    it("refuses a name that is only spaces, and another venue's room to copy", async () => {
        expect(addRoomInput.safeParse({ venueId: VENUE, id: BAR, name: "   " }).success).toBe(false);
        db.rooms.push({ id: "0196f1d2-0000-7000-8000-00000000c0ff", venueId: "other", name: "Theirs", position: 0, tables: [] });
        await expect(rooms.addRoom(addRoomInput.parse({ venueId: VENUE, id: BAR, name: "Bar", copyFrom: "0196f1d2-0000-7000-8000-00000000c0ff" }), manager)).rejects.toMatchObject({ key: "floor.roomGone" });
    });

    it("renames a room with the floor's save", async () => {
        await orders.saveFloor({ venueId: VENUE, roomId: TERRACE, name: "Terraza", tables: [] }, manager.id);
        expect(db.rooms.find((r) => r.id === TERRACE)?.name).toBe("Terraza");
    });

    it("puts the rooms in the order given, and refuses a list that misses one", async () => {
        await rooms.orderRooms(orderRoomsInput.parse({ venueId: VENUE, roomIds: [TERRACE, DINING] }), manager);
        expect(db.rooms.map((r) => [r.id, r.position])).toEqual([[DINING, 1], [TERRACE, 0]]);
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, expect.objectContaining({ kind: "room.order" }));
        await expect(rooms.orderRooms({ venueId: VENUE, roomIds: [TERRACE] }, manager)).rejects.toMatchObject({ key: "floor.roomsChanged" });
        expect(orderRoomsInput.safeParse({ venueId: VENUE, roomIds: [TERRACE, TERRACE] }).success).toBe(false);
    });

    it("deletes a room with no open check, and audits what it had", async () => {
        await rooms.deleteRoom(deleteRoomInput.parse({ venueId: VENUE, roomId: DINING }), manager);
        expect(db.rooms.map((r) => r.id)).toEqual([TERRACE]);
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), manager, expect.objectContaining({ kind: "room.delete", subjectId: DINING, payload: { name: "Dining room", tables: ["1", "2"] } }));
    });

    it("refuses to delete a room while one of its tables has an open check, naming the table", async () => {
        db.open.add(T2);
        await expect(rooms.deleteRoom({ venueId: VENUE, roomId: DINING }, manager)).rejects.toMatchObject({ key: "floor.roomBusy", values: { table: "2" } });
        expect(db.rooms.map((r) => r.id)).toEqual([DINING, TERRACE]);
        expect(db.audit).not.toHaveBeenCalled();
    });

    it("never deletes the last room", async () => {
        await rooms.deleteRoom({ venueId: VENUE, roomId: TERRACE }, manager);
        await expect(rooms.deleteRoom({ venueId: VENUE, roomId: DINING }, manager)).rejects.toMatchObject({ key: "floor.lastRoom" });
        expect(db.rooms.map((r) => r.id)).toEqual([DINING]);
    });

    it("a linked device cannot touch another venue's rooms", async () => {
        const device = { id: "d", name: "Bar tablet", device: true, venueId: "0196f1d2-0000-7000-8000-00000000c0aa" };
        await expect(rooms.deleteRoom({ venueId: VENUE, roomId: TERRACE }, device)).rejects.toMatchObject({ key: "orders.gone" });
        await expect(rooms.addRoom(addRoomInput.parse({ venueId: VENUE, id: BAR, name: "Bar" }), device)).rejects.toMatchObject({ key: "orders.gone" });
        expect(db.rooms).toHaveLength(2);
    });
});
