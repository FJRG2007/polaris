/**
 * The same device reached a second way is moved, not listed twice - within one
 * owner's install only - and a device that leaves the house is marked gone,
 * never deleted, with the offer to restore it if it comes back.
 *
 * The sync runs for real against an in-memory stand-in for the three tables it
 * touches, so what is asserted is the rows it leaves behind.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const tables: { accounts: Row[]; devices: Row[]; events: Row[] } = {
    accounts: [],
    devices: [],
    events: []
};
let seq = 0;

function same(a: unknown, b: unknown): boolean {
    if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
    return (a ?? null) === (b ?? null);
}

function matches(row: Row, where: Row | undefined): boolean {
    for (const [key, cond] of Object.entries(where ?? {})) {
        if (key === "OR") {
            if (!(cond as Row[]).some((each) => matches(row, each))) return false;
            continue;
        }
        if (key === "account" || key === "device") {
            const linked =
                key === "account"
                    ? tables.accounts.find((each) => each.id === row.accountId)
                    : tables.devices.find((each) => each.id === row.deviceId);
            if (!linked || !matches(linked, cond as Row)) return false;
            continue;
        }
        const value = row[key];
        if (cond === null || typeof cond !== "object" || cond instanceof Date) {
            if (!same(value, cond)) return false;
            continue;
        }
        const c = cond as Row;
        if ("in" in c && !(c.in as unknown[]).some((each) => same(each, value))) return false;
        if ("notIn" in c && (c.notIn as unknown[]).some((each) => same(each, value))) return false;
        if ("not" in c && same(value, c.not)) return false;
        if ("gte" in c && !(value instanceof Date && value >= (c.gte as Date))) return false;
    }
    return true;
}

function shaped(row: Row): Row {
    return {
        ...row,
        labels: [],
        account: tables.accounts.find((each) => each.id === row.accountId) ?? null,
        device: tables.devices.find((each) => each.id === row.deviceId) ?? null
    };
}

function unique(candidate: Row, except?: Row): void {
    const clash = tables.devices.find(
        (each) =>
            each !== except &&
            each.accountId === candidate.accountId &&
            each.externalId === candidate.externalId
    );
    if (clash) throw new Error("fixture: unique (accountId, externalId)");
}

const DEVICE_DEFAULTS = {
    zone: null,
    placeId: null,
    roomId: null,
    model: null,
    firmware: null,
    batteryLowPercent: null,
    controllable: true,
    value: null,
    unit: null,
    climate: null,
    air: null,
    light: null,
    appliance: null,
    litter: null,
    switchSettings: null,
    reach: null,
    stateAt: null,
    goneAt: null,
    returnedAt: null
};

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: null },
    prisma: {
        $transaction: async (run: (tx: unknown) => Promise<unknown>) =>
            run((await import("@polaris/db")).prisma),
        placeDeviceOrder: { findMany: async () => [], update: async () => ({}) },
        placeFavorite: { deleteMany: async () => ({ count: 0 }) },
        placeDeviceAccount: {
            findFirst: async ({ where }: { where: Row }) =>
                tables.accounts.find((row) => matches(row, where)) ?? null,
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                const rows = tables.accounts.filter((row) => matches(row, where));
                for (const row of rows) Object.assign(row, data);
                return { count: rows.length };
            }
        },
        placeDevice: {
            count: async ({ where }: { where: Row }) =>
                tables.devices.filter((row) => matches(row, where)).length,
            findMany: async ({ where }: { where: Row }) =>
                tables.devices.filter((row) => matches(row, where)).map(shaped),
            findFirst: async ({ where }: { where: Row }) => {
                const row = tables.devices.find((each) => matches(each, where));
                return row ? shaped(row) : null;
            },
            update: async ({ where, data }: { where: Row; data: Row }) => {
                const row = tables.devices.find((each) => matches(each, where))!;
                return shaped(Object.assign(row, data));
            },
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                const rows = tables.devices.filter((row) => matches(row, where));
                for (const row of rows) {
                    unique({ ...row, ...data }, row);
                    Object.assign(row, data);
                }
                return { count: rows.length };
            },
            upsert: async ({
                where,
                update,
                create
            }: {
                where: { accountId_externalId: Row };
                update: Row;
                create: Row;
            }) => {
                const found = tables.devices.find((row) =>
                    matches(row, where.accountId_externalId)
                );
                if (found) return shaped(Object.assign(found, update));
                const row = { ...DEVICE_DEFAULTS, id: `new-${(seq += 1)}`, ...create };
                unique(row);
                tables.devices.push(row);
                return shaped(row);
            },
            deleteMany: async ({ where }: { where: Row }) => {
                const before = tables.devices.length;
                tables.devices = tables.devices.filter((row) => !matches(row, where));
                return { count: before - tables.devices.length };
            }
        },
        placeDeviceEvent: {
            create: async ({ data }: { data: Row }) => {
                tables.events.push({ id: `event-${(seq += 1)}`, ...data });
                return data;
            },
            createMany: async () => ({ count: 0 }),
            findMany: async ({ where }: { where: Row }) =>
                tables.events
                    .filter((row) => matches(row, where))
                    .sort((a, b) => (b.at as Date).getTime() - (a.at as Date).getTime())
                    .map(shaped)
        }
    }
}));

/** What the account being read answers with. */
let reading: string[] = [];
/** A refusal the account being read answers with, its devices read another way. */
let refusing: "lapsed" | null = null;
/** What the source calls each device now; unset is its default name. */
let calledNow: string | null = null;
/** Whether what the account lists answers: false is a list of what it knew. */
let silent = false;
const accountFailed = vi.fn(async (..._args: unknown[]) => undefined);
function snapshotsFor(ids: readonly string[]) {
    return ids.map((externalId) => ({
        externalId,
        kind: "outlet",
        name: calledNow ?? `Smart Plug ${externalId}`,
        model: "",
        firmware: "",
        state: "on",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: !silent
    }));
}

vi.mock("@polaris-app/places/src/lib/device-accounts", () => ({
    listAccounts: async (installedAppId: string) =>
        tables.accounts.filter((row) => row.installedAppId === installedAppId),
    isConnectable: () => true,
    accountWithCredentials: async (_install: string, id: string) => ({
        view: tables.accounts.find((row) => row.id === id),
        credentials: {}
    }),
    driverFor: () => ({
        act: async () => undefined,
        list: async () => {
            if (!refusing) return snapshotsFor(reading);
            const { DriverError } = await import("@polaris-app/places/src/lib/drivers/contract");
            throw new DriverError("Plan ran out", refusing, snapshotsFor(reading));
        }
    }),
    markSynced: async () => undefined,
    accountFailed: (...args: unknown[]) => accountFailed(...args)
}));

vi.mock("@polaris-app/places/src/lib/device-live", () => ({
    announceDevices: () => undefined,
    announceAccounts: () => undefined,
    hasListeners: () => false
}));
vi.mock("@polaris-app/places/src/lib/litter-alerts", () => ({
    previousLitter: async () => new Map(),
    tellLitter: async () => undefined
}));
vi.mock("@polaris-app/places/src/lib/automation-runtime", () => ({
    observePresses: vi.fn(),
    observeDevices: vi.fn()
}));
const dropGrantsFor = vi.fn(async () => undefined);
vi.mock("@polaris/app-host", () => ({ host: { accessGrants: { dropGrantsFor } } }));

const devices = await import("@polaris-app/places/src/lib/devices");
const handover = await import("@polaris-app/places/src/lib/device-handover");

const MINE = "install-mine";
const THEIRS = "install-theirs";

function account(id: string, connection: string, at: number, install = MINE, status = "ok"): Row {
    const row = {
        id,
        installedAppId: install,
        brand: "Tuya",
        connection,
        label: "Home",
        status,
        createdAt: new Date(at)
    };
    tables.accounts.push(row);
    return row;
}

function device(id: string, accountId: string, externalId: string, overrides: Row = {}): Row {
    const owner = tables.accounts.find((row) => row.id === accountId)!;
    const row = {
        ...DEVICE_DEFAULTS,
        id,
        installedAppId: owner.installedAppId,
        accountId,
        vendor: "tuya",
        kind: "outlet",
        externalId,
        name: "Desk lamp",
        // Named here, over what the source calls it: a row from after the source
        // name was kept.
        sourceName: `Smart Plug ${externalId}`,
        state: "off",
        doorState: "none",
        batteryPercent: null,
        batteryCritical: false,
        online: true,
        createdAt: new Date(0),
        ...overrides
    };
    tables.devices.push(row);
    return row;
}

/** One account read, listing these Tuya device ids. */
async function sync(accountId: string, ...ids: string[]): Promise<void> {
    reading = ids;
    const install = tables.accounts.find((row) => row.id === accountId)!.installedAppId as string;
    const result = await devices.syncDevices(install, { only: [accountId] });
    expect(result.error).toBeNull();
}

const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

const rowsOf = (externalId: string) =>
    tables.devices.filter((row) => row.externalId === externalId);

beforeEach(() => {
    tables.accounts = [];
    tables.devices = [];
    tables.events = [];
    reading = [];
    refusing = null;
    calledNow = null;
    silent = false;
    accountFailed.mockClear();
    dropGrantsFor.mockClear();
});

describe("the same owner switching connections", () => {
    it("moves the Tuya cloud project's device onto the Smart Life one, row and all", async () => {
        account("cloud", "tuya-cloud", 1, MINE, "lapsed");
        account("app", "tuya-app", 2);
        device("lamp", "cloud", "bf01", {
            name: "Warehouse lamp",
            sourceName: "Smart Plug bf01",
            roomId: "room-1"
        });
        tables.events.push({ id: "e1", deviceId: "lamp", action: "turn-on", at: new Date(5) });

        await sync("app", "bf01");

        expect(rowsOf("bf01")).toHaveLength(1);
        const moved = rowsOf("bf01")[0]!;
        expect(moved).toMatchObject({
            id: "lamp",
            accountId: "app",
            name: "Warehouse lamp",
            roomId: "room-1",
            state: "on"
        });
        // Its history is still its own, with the move written into it.
        expect(tables.events.map((event) => [event.deviceId, event.action])).toEqual([
            ["lamp", "turn-on"],
            ["lamp", "moved"]
        ]);
        // Nothing is left on the old connection for removing it to take.
        expect(tables.devices.filter((row) => row.accountId === "cloud")).toEqual([]);
        const [summary] = await handover.recentHandovers(MINE);
        expect(summary).toEqual({ from: "cloud", to: "app", count: 1 });
    });

    it("is idempotent, and never trades the device back and forth while both work", async () => {
        account("cloud", "tuya-cloud", 1);
        account("app", "tuya-app", 2);
        device("lamp", "cloud", "bf01");

        await sync("app", "bf01");
        await sync("app", "bf01");
        // The older connection, still working, reads the same device: left alone.
        await sync("cloud", "bf01");
        await sync("app", "bf01");

        expect(rowsOf("bf01")).toEqual([expect.objectContaining({ id: "lamp", accountId: "app" })]);
        expect(tables.events.filter((event) => event.action === "moved")).toHaveLength(1);
    });

    it("gives the device back to the older connection when the newer one stops working", async () => {
        account("cloud", "tuya-cloud", 1);
        const app = account("app", "tuya-app", 2);
        device("lamp", "app", "bf01");
        app.status = "unauthorized";

        await sync("cloud", "bf01");

        expect(rowsOf("bf01")).toEqual([
            expect.objectContaining({ id: "lamp", accountId: "cloud" })
        ]);
    });

    it("never matches across connections whose ids are not the make's own", async () => {
        account("bridge-a", "hue-bridge", 1);
        account("bridge-b", "hue-bridge", 2);
        device("light-a", "bridge-a", "1");

        await sync("bridge-b", "1");

        expect(
            rowsOf("1")
                .map((row) => row.accountId)
                .sort()
        ).toEqual(["bridge-a", "bridge-b"]);
    });

    it("leaves two rows made before this existed as they are rather than merging them", async () => {
        account("cloud", "tuya-cloud", 1, MINE, "lapsed");
        account("app", "tuya-app", 2);
        device("old", "cloud", "bf01");
        device("dup", "app", "bf01");

        await sync("app", "bf01");

        expect(
            rowsOf("bf01")
                .map((row) => row.id)
                .sort()
        ).toEqual(["dup", "old"]);
    });
});

describe("a connection its maker refuses, with its devices still answering here", () => {
    it("keeps its own devices current, takes none from a working one, and still says it lapsed", async () => {
        account("app", "tuya-app", 1);
        account("cloud", "tuya-cloud", 2);
        device("lamp", "cloud", "bf01", { state: "off", roomId: "room-1" });
        device("fan", "app", "bf02");
        refusing = "lapsed";
        reading = ["bf01", "bf02"];

        const result = await devices.syncDevices(MINE, { only: ["cloud"] });

        expect(result.failed).toEqual(["cloud"]);
        expect(rowsOf("bf01")).toEqual([
            expect.objectContaining({
                id: "lamp",
                accountId: "cloud",
                state: "on",
                roomId: "room-1"
            })
        ]);
        // Newer, but refused: the working connection keeps its device.
        expect(rowsOf("bf02")).toEqual([expect.objectContaining({ id: "fan", accountId: "app" })]);
        expect(tables.events.filter((event) => event.action === "moved")).toEqual([]);
        expect(accountFailed).toHaveBeenCalledWith(
            "cloud",
            expect.objectContaining({ kind: "lapsed" })
        );
    });

    it("does not pull a device that came back off another connection", async () => {
        account("app", "tuya-app", 1);
        account("cloud", "tuya-cloud", 2);
        device("lamp", "app", "bf03", { goneAt: new Date(1) });
        refusing = "lapsed";
        reading = ["bf03"];

        await devices.syncDevices(MINE, { only: ["cloud"] });

        expect(rowsOf("bf03")).toEqual([
            expect.objectContaining({ id: "lamp", accountId: "app", returnedAt: null })
        ]);
    });

    it("hands everything to the app sign-in that replaces it, ids and rooms kept", async () => {
        account("cloud", "tuya-cloud", 1, MINE, "lapsed");
        device("lamp", "cloud", "bf01", { name: "Hall", roomId: "room-1" });
        device("plug", "cloud", "bf02", { name: "Kettle", roomId: "room-2" });
        account("app", "tuya-app", 2);

        await sync("app", "bf01", "bf02");

        expect(tables.devices.map((row) => [row.id, row.accountId, row.name, row.roomId])).toEqual([
            ["lamp", "app", "Hall", "room-1"],
            ["plug", "app", "Kettle", "room-2"]
        ]);
        // Left with nothing, the lapsed project is replaced rather than failing:
        // its refusal is cleared and the background reads stop asking it.
        expect(tables.accounts.find((row) => row.id === "cloud")).toMatchObject({
            status: "replaced",
            statusNote: null
        });
        refusing = "lapsed";
        await devices.syncDevices(MINE, { only: ["cloud"] });
        expect(accountFailed).not.toHaveBeenCalled();
        expect(tables.accounts.find((row) => row.id === "cloud")!.status).toBe("replaced");
    });

    it("stays failing while it still holds a device the app sign-in does not list", async () => {
        account("cloud", "tuya-cloud", 1, MINE, "lapsed");
        device("lamp", "cloud", "bf01");
        device("plug", "cloud", "bf02");
        account("app", "tuya-app", 2);

        await sync("app", "bf01");

        expect(rowsOf("bf02")[0]!.accountId).toBe("cloud");
        expect(tables.accounts.find((row) => row.id === "cloud")!.status).toBe("lapsed");
    });
});

describe("a device that changes hands", () => {
    it("lands on the new owner's install as a new device, and nothing of the old one's travels", async () => {
        account("mine", "tuya-app", 1, MINE);
        account("theirs", "tuya-app", 2, THEIRS);
        device("lamp", "mine", "bf01", { name: "Warehouse lamp", roomId: "room-1" });
        tables.events.push({ id: "e1", deviceId: "lamp", action: "turn-on", at: new Date(5) });

        await sync("theirs", "bf01");

        const theirs = rowsOf("bf01").find((row) => row.installedAppId === THEIRS)!;
        expect(theirs.id).not.toBe("lamp");
        expect(theirs).toMatchObject({ name: "Smart Plug bf01", roomId: null });
        expect(tables.events.filter((event) => event.deviceId === theirs.id)).toEqual([]);
        // The previous owner's row is untouched by somebody else connecting it.
        expect(tables.devices.find((row) => row.id === "lamp")).toMatchObject({
            accountId: "mine",
            goneAt: null
        });
    });

    it("is marked gone on the old owner's side, kept with its history, and acts on nothing", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01", { stateAt: ago(5) });
        device("plug", "mine", "bf02");
        tables.events.push({ id: "e1", deviceId: "lamp", action: "turn-on", at: new Date(5) });

        await sync("mine", "bf02");

        const lamp = tables.devices.find((row) => row.id === "lamp")!;
        expect(lamp.goneAt).toBeInstanceOf(Date);
        expect(lamp.online).toBe(false);
        expect(tables.events.filter((event) => event.outcome !== "failed")).toHaveLength(1);
        expect(dropGrantsFor).not.toHaveBeenCalled();
        const [view] = await devices.listDevices(MINE);
        expect(view!.gone).toBe("away");
        await expect(devices.actOnDevice(MINE, "lamp", "turn-on")).rejects.toThrow(
            /has not been seen on any of this house's connections/
        );
        // The refused press is written down like any other that did not happen.
        expect(
            tables.events.filter((event) => event.deviceId === "lamp" && event.outcome === "failed")
        ).toEqual([
            expect.objectContaining({
                action: "turn-on",
                via: "polaris",
                note: expect.stringContaining("has not been seen")
            })
        ]);
        // An automation's read of it finds nothing to act on.
        const { prisma } = await import("@polaris/db");
        expect(
            await prisma.placeDevice.findFirst({
                where: { id: "lamp", installedAppId: MINE, goneAt: null }
            })
        ).toBeNull();
    });

    it("offers to restore it when it comes back, and restoring keeps its id and history", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01", { name: "Warehouse lamp", stateAt: ago(40) });
        device("plug", "mine", "bf02");
        tables.events.push({ id: "e1", deviceId: "lamp", action: "turn-on", at: new Date(5) });
        await sync("mine", "bf02");
        // Away for weeks: it may have spent the time with somebody else.
        tables.devices.find((row) => row.id === "lamp")!.goneAt = ago(20);

        await sync("mine", "bf01", "bf02");
        expect(rowsOf("bf01")).toHaveLength(1);
        expect((await devices.listDevices(MINE)).find((row) => row.id === "lamp")!.gone).toBe(
            "back"
        );
        await expect(devices.actOnDevice(MINE, "lamp", "turn-on")).rejects.toThrow(
            /is back - restore it in Places/
        );

        const restored = await devices.restoreDevice(MINE, "lamp");
        expect(restored).toMatchObject({ id: "lamp", name: "Warehouse lamp", gone: null });
        expect(
            tables.events.filter((event) => event.deviceId === "lamp" && event.outcome !== "failed")
        ).toHaveLength(1);
    });

    it("comes back through another of the owner's connections as an offer, moved onto it", async () => {
        account("cloud", "tuya-cloud", 1);
        account("app", "tuya-app", 2);
        device("lamp", "cloud", "bf01");
        device("plug", "cloud", "bf02");
        await sync("cloud", "bf02");

        await sync("app", "bf01");

        expect(rowsOf("bf01")).toEqual([
            expect.objectContaining({ id: "lamp", accountId: "app", returnedAt: expect.any(Date) })
        ]);
    });

    it("starting afresh removes the old row, and the next read lists a new device", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01");
        device("plug", "mine", "bf02");
        await sync("mine", "bf02");
        tables.devices.find((row) => row.id === "lamp")!.goneAt = ago(20);
        await sync("mine", "bf01", "bf02");

        await devices.forgetDevice(MINE, "lamp");
        expect(dropGrantsFor).toHaveBeenCalledWith("place.device", "lamp");
        await sync("mine", "bf01");

        expect(rowsOf("bf01")).toEqual([
            expect.objectContaining({ goneAt: null, name: "Smart Plug bf01" })
        ]);
        expect(rowsOf("bf01")[0]!.id).not.toBe("lamp");
    });

    it("refuses to remove for good a device that is still here", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01");
        await expect(devices.forgetDevice(MINE, "lamp")).rejects.toThrow();
        expect(rowsOf("bf01")).toHaveLength(1);
    });
});

describe("a device is not gone because one listing lacked it", () => {
    const lamp = () => tables.devices.find((row) => row.id === "lamp")!;

    it("keeps one that was seen this week, and marks it once it has been away for days", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01", { stateAt: ago(1) });
        device("plug", "mine", "bf02");

        await sync("mine", "bf02");
        expect(lamp().goneAt).toBeNull();

        lamp().stateAt = ago(4);
        await sync("mine", "bf02");
        expect(lamp().goneAt).toBeInstanceOf(Date);
    });

    it("never marks one from a list its maker refused, however old its last reading", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01", { stateAt: ago(30) });
        device("plug", "mine", "bf02");
        refusing = "lapsed";

        reading = ["bf02"];
        await devices.syncDevices(MINE, { only: ["mine"] });

        expect(lamp().goneAt).toBeNull();
    });

    it("never marks any from an empty list", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01", { stateAt: ago(30) });

        await sync("mine");

        expect(lamp().goneAt).toBeNull();
    });

    it("reads most of an account going quiet at once as an outage, until it lasts weeks", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01", { stateAt: ago(5) });
        device("fan", "mine", "bf03", { stateAt: ago(5) });
        device("plug", "mine", "bf02");

        await sync("mine", "bf02");
        expect(lamp().goneAt).toBeNull();
        expect(tables.devices.find((row) => row.id === "fan")!.goneAt).toBeNull();

        lamp().stateAt = ago(20);
        tables.devices.find((row) => row.id === "fan")!.stateAt = ago(20);
        await sync("mine", "bf02");
        expect(lamp().goneAt).toBeInstanceOf(Date);
    });

    it("returns on its own when it answers within a week, with no restore to press", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01", { goneAt: ago(1), stateAt: ago(4) });

        await sync("mine", "bf01");

        expect(lamp()).toMatchObject({ goneAt: null, returnedAt: null, online: true });
        const [view] = await devices.listDevices(MINE);
        expect(view!.gone).toBeNull();
    });

    it("returns on its own from the earlier flag, for a device already waiting to be restored", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01", { goneAt: ago(1), returnedAt: ago(0.5) });

        await sync("mine", "bf01");

        expect(lamp()).toMatchObject({ goneAt: null, returnedAt: null });
    });

    it("waits to be restored when it was away for more than a week", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01", { goneAt: ago(9) });

        await sync("mine", "bf01");

        expect(lamp().goneAt).toBeInstanceOf(Date);
        expect(lamp().returnedAt).toBeInstanceOf(Date);
    });

    it("does not come back on a refused account's list of what it last knew", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01", { goneAt: ago(1) });
        refusing = "lapsed";
        silent = true;
        reading = ["bf01"];

        await devices.syncDevices(MINE, { only: ["mine"] });

        // Listed, but nobody answered for it: offered back, not restored.
        expect(lamp().goneAt).toBeInstanceOf(Date);
        expect(lamp().returnedAt).toBeInstanceOf(Date);
    });

    it("lets a press through once the device answers locally again after an outage", async () => {
        account("mine", "tuya-app", 1, MINE);
        device("lamp", "mine", "bf01", { goneAt: ago(1), reach: "local", online: true });

        const acted = await devices.actOnDevice(MINE, "lamp", "turn-on");

        expect(acted.id).toBe("lamp");
        expect(lamp().goneAt).toBeNull();
    });
});

describe("who keeps a device", () => {
    it("is the newer connection between two that work, and whichever works otherwise", () => {
        const old = { createdAt: new Date(1) };
        const newer = { createdAt: new Date(2) };
        expect(handover.takesOver(newer, { ...old, status: "ok" })).toBe(true);
        expect(handover.takesOver(old, { ...newer, status: "ok" })).toBe(false);
        expect(handover.takesOver(old, { ...newer, status: "lapsed" })).toBe(true);
    });

    it("shares ids only between connections that say so", () => {
        expect(handover.connectionsSharingIds("tuya-app").sort()).toEqual([
            "tuya-app",
            "tuya-cloud"
        ]);
        expect(handover.connectionsSharingIds("hue-bridge")).toEqual([]);
    });
});

describe("a name changed at the source", () => {
    async function syncCalled(accountId: string, name: string | null, id: string): Promise<void> {
        calledNow = name;
        await sync(accountId, id);
    }

    it("is recorded on import and follows the source while never renamed here", async () => {
        account("app", "tuya-app", 1);

        await syncCalled("app", "Plug A", "bf01");
        expect(rowsOf("bf01")[0]).toMatchObject({ name: "Plug A", sourceName: "Plug A" });

        await syncCalled("app", "Plug B", "bf01");
        expect(rowsOf("bf01")[0]).toMatchObject({ name: "Plug B", sourceName: "Plug B" });

        await syncCalled("app", "Plug C", "bf01");
        expect(rowsOf("bf01")[0]).toMatchObject({ name: "Plug C", sourceName: "Plug C" });
    });

    it("never replaces a name set here, and keeps tracking the source behind it", async () => {
        account("app", "tuya-app", 1);
        await syncCalled("app", "Plug A", "bf01");
        const id = rowsOf("bf01")[0]!.id as string;

        await devices.updateDevice(MINE, id, {
            name: "Hall lamp",
            zone: "",
            placeId: null,
            controllable: true
        });
        await syncCalled("app", "Plug B", "bf01");

        expect(rowsOf("bf01")[0]).toMatchObject({ name: "Hall lamp", sourceName: "Plug B" });
    });

    it("keeps a rename made here on a row that predates the source name", async () => {
        account("app", "tuya-app", 1);
        device("lamp", "app", "bf01", { name: "Old name", sourceName: null });

        await devices.updateDevice(MINE, "lamp", {
            name: "Hall lamp",
            zone: "",
            placeId: null,
            controllable: true
        });
        await syncCalled("app", "Plug B", "bf01");

        expect(rowsOf("bf01")[0]).toMatchObject({ name: "Hall lamp", sourceName: "Plug B" });
    });

    it("keeps the name of a row that predates the source name, and records the source", async () => {
        account("app", "tuya-app", 1);
        device("lamp", "app", "bf01", { name: "Hall lamp", sourceName: null });

        await syncCalled("app", "Plug B", "bf01");
        expect(rowsOf("bf01")[0]).toMatchObject({ name: "Hall lamp", sourceName: "Plug B" });

        await syncCalled("app", "Plug C", "bf01");
        expect(rowsOf("bf01")[0]).toMatchObject({ name: "Hall lamp", sourceName: "Plug C" });
    });

    it("follows the source on a legacy row once it is renamed to the source's name", async () => {
        account("app", "tuya-app", 1);
        device("lamp", "app", "bf01", { name: "Plug A", sourceName: null });
        await syncCalled("app", "Plug B", "bf01");

        await devices.updateDevice(MINE, "lamp", {
            name: "Plug B",
            zone: "",
            placeId: null,
            controllable: true
        });
        await syncCalled("app", "Plug C", "bf01");

        expect(rowsOf("bf01")[0]).toMatchObject({ name: "Plug C", sourceName: "Plug C" });
    });

    it.each([
        ["the source keeps its name", "Plug A"],
        ["the source renames it too", "Plug B"]
    ])("keeps a rename made here while a sync is under way, when %s", async (_, source) => {
        account("app", "tuya-app", 1);
        await syncCalled("app", "Plug A", "bf01");
        const db = (await import("@polaris/db")).prisma;
        const findMany = db.placeDevice.findMany;
        let renamed = false;
        const spy = vi
            .spyOn(db.placeDevice, "findMany")
            .mockImplementation(async (args: { where: Row; select?: Row }) => {
                const found = await findMany(args);
                if (!renamed && args.select?.sourceName && !args.select.id) {
                    renamed = true;
                    Object.assign(rowsOf("bf01")[0]!, { name: "Hall lamp", sourceName: "Plug A" });
                }
                return found;
            });

        await syncCalled("app", source, "bf01");
        spy.mockRestore();
        expect(renamed).toBe(true);
        expect(rowsOf("bf01")[0]).toMatchObject({ name: "Hall lamp" });

        await syncCalled("app", source, "bf01");
        expect(rowsOf("bf01")[0]).toMatchObject({ name: "Hall lamp", sourceName: source });
    });

    it("does not blank a name when the source lists none", async () => {
        account("app", "tuya-app", 1);
        await syncCalled("app", "Plug A", "bf01");

        await syncCalled("app", "  ", "bf01");

        expect(rowsOf("bf01")[0]).toMatchObject({ name: "Plug A", sourceName: "Plug A" });
    });
});
