/**
 * A device that replaces another takes over everything built on the old one:
 * its name, room, groups, automations and lent access - then the old one goes.
 *
 * The rules are pure; the service runs against an in-memory stand-in for the
 * rows it touches, asserting what the new device and the documents end up as.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    mergedLabels,
    replaceIssue,
    swapId
} from "@polaris-app/places/src/lib/device-replace-kinds";

type Row = Record<string, any>;
let devices: Row[] = [];
let documents: Record<string, { id: string; value: unknown }[]> = {};
let grants: Row[] = [];
let createdLabels: Row[] = [];
let deleted: string[] = [];
let announced: unknown[] = [];
let moves: { table: string; from: string; to: string }[] = [];

/** A statement as text, with the identifiers put in and the bound values apart. */
function flat(query: { strings: string[]; values: unknown[] }) {
    let text = "";
    const params: unknown[] = [];
    query.strings.forEach((piece, index) => {
        text += piece;
        if (index >= query.values.length) return;
        const value = query.values[index] as any;
        if (value && typeof value === "object" && Array.isArray(value.strings))
            text += value.strings.join("");
        else {
            params.push(value);
            text += "?";
        }
    });
    return { text, params };
}

const tx = {
    placeDevice: {
        update: async ({ where, data }: Row) => {
            Object.assign(devices.find((row) => row.id === where.id)!, data);
        },
        delete: async ({ where }: Row) => {
            deleted.push(where.id);
            devices = devices.filter((row) => row.id !== where.id);
        }
    },
    placeDeviceLabel: {
        createMany: async ({ data }: Row) => {
            createdLabels.push(...data);
        }
    },
    placeDeviceOrder: { findMany: async () => [], update: async () => ({}) },
    placeFavorite: {
        updateMany: async () => undefined,
        deleteMany: async () => undefined
    },
    accessGrant: {
        updateMany: async ({ where, data }: Row) => {
            for (const grant of grants)
                if (grant.subjectType === where.subjectType && grant.subjectId === where.subjectId)
                    Object.assign(grant, data);
        }
    },
    $queryRaw: async (query: any) => {
        const { text } = flat(query);
        const table = Object.keys(documents).find((name) => text.includes(`"${name}"`))!;
        return documents[table]!.filter((doc) => JSON.stringify(doc.value).includes("old"));
    },
    $executeRaw: async (query: any) => {
        const { text, params } = flat(query);
        if (text.startsWith("UPDATE") && text.includes('SET "deviceId"')) {
            const table = text.match(/UPDATE "(\w+)"/)![1]!;
            moves.push({ table, to: params[0] as string, from: params[1] as string });
            return;
        }
        const table = Object.keys(documents).find((name) => text.includes(`"${name}"`))!;
        const [json, id] = params as [string, string];
        documents[table]!.find((doc) => doc.id === id)!.value = JSON.parse(json);
    }
};

vi.mock("@polaris/db", () => ({
    Prisma: {
        sql: (strings: string[], ...values: unknown[]) => ({ strings, values }),
        raw: (text: string) => ({ strings: [text], values: [] })
    },
    prisma: {
        placeDevice: {
            findFirst: async ({ where }: Row) => devices.find((row) => row.id === where.id) ?? null
        },
        $transaction: async (run: (client: typeof tx) => Promise<void>) => run(tx)
    }
}));
vi.mock("@polaris/app-host", () => ({
    host: { accessGrants: { dropGrantsFor: async () => undefined } }
}));
vi.mock("@polaris-app/places/src/lib/devices", () => ({
    getDevice: async (_install: string, id: string) => ({
        id,
        name: devices.find((row) => row.id === id)?.name
    })
}));
vi.mock("@polaris-app/places/src/lib/device-live", () => ({
    announceDevices: (...args: unknown[]) => announced.push(args)
}));

import { replaceDevice } from "@polaris-app/places/src/lib/device-replace";

function row(id: string, over: Row = {}): Row {
    return {
        id,
        kind: "light",
        name: id,
        zone: null,
        placeId: "p1",
        roomId: null,
        controllable: true,
        batteryLowPercent: null,
        readingsOff: [],
        goneAt: null,
        online: true,
        labels: [],
        ...over
    };
}

beforeEach(() => {
    devices = [
        row("old", {
            name: "Salon lamp",
            zone: "Corner",
            roomId: "room-salon",
            online: false,
            controllable: false,
            readingsOff: ["power"],
            labels: [{ labelId: "group-salon" }]
        }),
        row("new", { name: "Lamp 2", labels: [{ labelId: "night" }] })
    ];
    documents = {
        PlaceAutomation: [
            { id: "a1", value: { steps: [{ kind: "device", deviceId: "old" }], name: "old lamp" } }
        ],
        PlacePanel: [{ id: "p1", value: [{ type: "device", id: "old" }] }],
        Automation: [{ id: "c1", value: { nodes: [{ config: { deviceId: "old" } }] } }],
        AutomationVersion: [
            { id: "v1", value: { nodes: [{ config: { targets: [{ id: "old" }] } }] } }
        ]
    };
    grants = [{ subjectType: "place.device", subjectId: "old", principalId: "guest" }];
    createdLabels = [];
    deleted = [];
    announced = [];
    moves = [];
});

describe("which device can replace which", () => {
    const next = { id: "n", kind: "light", gone: null, placeId: "p1" };
    const old = { id: "o", kind: "light", gone: null, online: false, placeId: "p1" };

    it("takes a silent one of the same kind", () => {
        expect(replaceIssue(next, old)).toBeNull();
        expect(replaceIssue(next, { ...old, online: true, gone: "away" })).toBeNull();
    });

    it("refuses itself, another kind and another place", () => {
        expect(replaceIssue(next, { ...old, id: "n" })).toBe("Choose another device to replace");
        expect(replaceIssue(next, { ...old, kind: "lock" })).toBe(
            "A device can only replace one of the same kind"
        );
        // One that still reports online is allowed: a reset lamp's old entry may.
        expect(replaceIssue(next, { ...old, online: true })).toBeNull();
        expect(replaceIssue(next, { ...old, placeId: "p2" })).toBe(
            "Those devices are at different places"
        );
    });

    it("merges labels without repeats, within what a device carries", () => {
        expect(mergedLabels(["a", "b"], ["b", "c"])).toEqual(["a", "b", "c"]);
        const many = Array.from({ length: 30 }, (_, index) => `l${index}`);
        expect(mergedLabels([], many)).toHaveLength(20);
    });

    it("points only whole references at the new id", () => {
        const swapped = swapId(
            { deviceId: "old", name: "old lamp", list: ["old", "olds"] },
            "old",
            "new"
        );
        expect(swapped.value).toEqual({ deviceId: "new", name: "old lamp", list: ["new", "olds"] });
        const same = { deviceId: "other" };
        expect(swapId(same, "old", "new")).toEqual({ value: same, changed: false });
    });
});

describe("replacing a device", () => {
    it("carries name, room, area, access setting and readings to the new one", async () => {
        await replaceDevice("install", "new", "old");
        const next = devices.find((each) => each.id === "new")!;
        expect(next).toMatchObject({
            name: "Salon lamp",
            zone: "Corner",
            roomId: "room-salon",
            controllable: false,
            readingsOff: ["power"]
        });
    });

    it("carries its groups, keeping the new device's own labels", async () => {
        await replaceDevice("install", "new", "old");
        expect(createdLabels.map((each) => each.labelId).sort()).toEqual(["group-salon", "night"]);
        expect(createdLabels.every((each) => each.deviceId === "new")).toBe(true);
    });

    it("points automations, panels and central graphs at the new device", async () => {
        await replaceDevice("install", "new", "old");
        expect(JSON.stringify(documents.PlaceAutomation![0]!.value)).toContain('"deviceId":"new"');
        expect(documents.PlacePanel![0]!.value).toEqual([{ type: "device", id: "new" }]);
        expect(JSON.stringify(documents.Automation![0]!.value)).toContain('"deviceId":"new"');
        expect(JSON.stringify(documents.AutomationVersion![0]!.value)).toContain('"id":"new"');
        // A name that merely contains the id is left as it was.
        expect((documents.PlaceAutomation![0]!.value as Row).name).toBe("old lamp");
    });

    it("moves what was lent, removes the old device and says so on the live stream", async () => {
        await replaceDevice("install", "new", "old");
        expect(grants[0]!.subjectId).toBe("new");
        expect(deleted).toEqual(["old"]);
        expect(announced).toHaveLength(1);
        expect((announced[0] as unknown[])[2]).toEqual(["old"]);
    });

    it("replaces one that still reports online", async () => {
        devices.find((each) => each.id === "old")!.online = true;
        await replaceDevice("install", "new", "old");
        expect(deleted).toEqual(["old"]);
    });

    it("moves the old device's history to the new one before removing it", async () => {
        await replaceDevice("install", "new", "old");
        expect(moves.map((move) => move.table).sort()).toEqual([
            "PlaceDeviceEvent",
            "PlaceDeviceReading",
            "PlaceDeviceReadingHour"
        ]);
        expect(moves.every((move) => move.from === "old" && move.to === "new")).toBe(true);
        expect(deleted).toEqual(["old"]);
    });

    it("refuses another kind and changes nothing", async () => {
        devices.find((each) => each.id === "old")!.kind = "lock";
        await expect(replaceDevice("install", "new", "old")).rejects.toThrow(
            "A device can only replace one of the same kind"
        );
        expect(deleted).toEqual([]);
        expect(devices.find((each) => each.id === "new")!.name).toBe("Lamp 2");
    });

    it("refuses a device that is not this install's", async () => {
        await expect(replaceDevice("install", "new", "nobody")).rejects.toThrow(
            "That device is not here"
        );
    });
});
