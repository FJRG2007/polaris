/**
 * The devices on record, written from the rows signed in on them.
 *
 * Rows sharing a proof become one device, two recorded devices a row proves
 * to be one are folded together, devices nothing is signed in on any more stop
 * being live, and an address is kept in one statement under the account's lock
 * so a write racing it widens it instead of failing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ADA = "11111111-1111-4111-8111-111111111111";
const OLD = "00000000-0000-7000-8000-000000000001";
const NEW = "00000000-0000-7000-8000-000000000002";
const SEEN = new Date("2026-10-04T10:00:00Z");

interface Row {
    [key: string]: unknown;
}

let steps: { op: string; args: unknown }[] = [];
let recorded: Row[] = [];
let addresses = 0;
let named: Row | null = null;
let owned = 2;
let targetHasCustomLabel = false;
let topDeviceUpdateMany = { count: 1 };

const sql = (strings: TemplateStringsArray) => strings.join("?");
const op =
    (name: string, answer: (args: Row) => unknown = () => ({ count: 0 })) =>
    async (args: Row) => {
        steps.push({ op: name, args });
        return answer(args);
    };

const tx = {
    $executeRaw: async (strings: TemplateStringsArray) => {
        steps.push({ op: "lock", args: sql(strings) });
        return 1;
    },
    $queryRaw: async (strings: TemplateStringsArray) => {
        steps.push({ op: "address", args: sql(strings) });
        addresses += 1;
        return [{ inserted: true }];
    },
    sessionDeviceProof: {
        findMany: op("proof.findMany", () => recorded),
        updateMany: op("proof.updateMany"),
        createMany: op("proof.createMany")
    },
    sessionState: { updateMany: op("state.updateMany") },
    sessionDevice: {
        create: op("device.create", () => ({ id: NEW })),
        findUnique: op("device.findUnique", () => ({
            countries: " ",
            search: "",
            lastSeenAt: SEEN
        })),
        findFirst: op("device.findFirst", () => named),
        count: async (args: Row) => {
            steps.push({ op: "device.count", args });
            const idFilter = (args["where"] as Row)["id"];
            const isOwnershipCheck =
                !!idFilter && typeof idFilter === "object" && "in" in (idFilter as Row);
            return isOwnershipCheck ? owned : targetHasCustomLabel ? 1 : 0;
        },
        update: op("device.update"),
        updateMany: op("device.updateMany"),
        deleteMany: op("device.deleteMany"),
        aggregate: op("device.aggregate", () => ({ _min: { firstSeenAt: SEEN } }))
    },
    sessionDeviceAddress: {
        findMany: op("address.findMany", () => []),
        count: async () => addresses,
        deleteMany: op("address.deleteMany")
    }
};

vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
        sessionDevice: {
            updateMany: op("top.device.updateMany", () => topDeviceUpdateMany)
        }
    }
}));

const { joinSessionDevices, nameSessionDevice, noteDeviceAddress, syncAccountDevices } =
    await import("@/lib/device-sessions/device-registry");

function browserSession(id: string, mark: string, extra: Row = {}): Row {
    return {
        kind: "session",
        id,
        browserMark: mark,
        app: "browser",
        os: "macOS",
        browser: "Firefox",
        ip: "203.0.113.4",
        lastSeenAt: SEEN,
        ...extra
    };
}

beforeEach(() => {
    steps = [];
    recorded = [];
    addresses = 0;
    named = null;
    owned = 2;
    targetHasCustomLabel = false;
    topDeviceUpdateMany = { count: 1 };
});

describe("syncAccountDevices", () => {
    it("puts two sessions of one browser on one new device and retires the rest", async () => {
        const placed = await syncAccountDevices(ADA, [
            browserSession("s1", "mark-1"),
            browserSession("s2", "mark-1")
        ] as never);
        expect([...placed]).toEqual([
            ["s1", NEW],
            ["s2", NEW]
        ]);
        expect(steps[0]!.op).toBe("lock");
        expect(steps.filter((step) => step.op === "device.create")).toHaveLength(1);
        const proofs = steps.find((step) => step.op === "proof.createMany")!.args as {
            data: Row[];
        };
        expect(proofs.data).toEqual([
            { userId: ADA, kind: "browser", value: "mark-1", deviceId: NEW }
        ]);
        const states = steps.find((step) => step.op === "state.updateMany")!.args as {
            where: Row;
            data: Row;
        };
        expect(states.where["sessionId"]).toEqual({ in: ["s1", "s2"] });
        expect(states.data).toEqual({ deviceId: NEW });
        const retired = steps.find((step) => step.op === "device.updateMany")!.args as {
            where: Row;
        };
        expect(retired.where["id"]).toEqual({ notIn: [NEW] });
    });

    it("folds two recorded devices one row proves to be the same into the oldest", async () => {
        recorded = [
            { kind: "browser", value: "mark-1", deviceId: NEW },
            { kind: "key", value: "key-1", deviceId: OLD }
        ];
        const placed = await syncAccountDevices(ADA, [
            browserSession("s1", "mark-1", { deviceKey: "key-1", app: "desktop" })
        ] as never);
        expect(placed.get("s1")).toBe(OLD);
        const moved = steps.find((step) => step.op === "proof.updateMany")!.args as {
            where: Row;
            data: Row;
        };
        expect(moved).toEqual({ where: { deviceId: { in: [NEW] } }, data: { deviceId: OLD } });
        const gone = steps
            .filter((step) => step.op === "device.deleteMany")
            .map((step) => (step.args as { where: Row }).where);
        expect(gone[0]).toEqual({ id: { in: [NEW] } });
        expect(steps.some((step) => step.op === "device.create")).toBe(false);
    });

    it("keeps each address in one upsert", async () => {
        await syncAccountDevices(ADA, [browserSession("s1", "mark-1")] as never);
        const writes = steps.filter((step) => step.op === "address");
        expect(writes).toHaveLength(1);
        expect(writes[0]!.args).toContain("ON CONFLICT");
    });
});

describe("noteDeviceAddress", () => {
    it("takes the account's lock before writing the address", async () => {
        await noteDeviceAddress({
            userId: ADA,
            deviceId: OLD,
            from: "203.0.113.4",
            to: "198.51.100.7"
        });
        expect(steps.map((step) => step.op)).toEqual(["lock", "address"]);
        expect(steps[1]!.args).toContain("ON CONFLICT");
    });
});

describe("nameSessionDevice", () => {
    it("writes the account's own name on its device, scoped to the account", async () => {
        const ok = await nameSessionDevice(ADA, OLD, "Work laptop");
        expect(ok).toBe(true);
        const write = steps.find((step) => step.op === "top.device.updateMany")!.args as {
            where: Row;
            data: Row;
        };
        expect(write.where).toEqual({ id: OLD, userId: ADA });
        expect(write.data["customLabel"]).toBe("Work laptop");
        expect(write.data["customLabelAt"]).toBeInstanceOf(Date);
    });

    it("clears the name and its timestamp together with null", async () => {
        await nameSessionDevice(ADA, OLD, null);
        const write = steps.find((step) => step.op === "top.device.updateMany")!.args as {
            data: Row;
        };
        expect(write.data).toEqual({ customLabel: null, customLabelAt: null });
    });

    it("is false for a device that is not the account's", async () => {
        topDeviceUpdateMany = { count: 0 };
        expect(await nameSessionDevice(ADA, OLD, "Work laptop")).toBe(false);
    });
});

describe("joinSessionDevices", () => {
    it("is false when the two devices are the same", async () => {
        expect(await joinSessionDevices(ADA, OLD, OLD)).toBe(false);
        expect(steps).toHaveLength(0);
    });

    it("is false when either device is not the account's own", async () => {
        owned = 1;
        expect(await joinSessionDevices(ADA, OLD, NEW)).toBe(false);
        expect(steps.some((step) => step.op === "proof.updateMany")).toBe(false);
    });

    it("folds the source into the target and marks its proofs as put there by the account", async () => {
        const ok = await joinSessionDevices(ADA, OLD, NEW);
        expect(ok).toBe(true);
        expect(steps[0]!.op).toBe("lock");
        const marked = steps.find((step) => step.op === "proof.updateMany")!.args as {
            where: Row;
            data: Row;
        };
        expect(marked.where).toEqual({ userId: ADA, deviceId: OLD });
        expect(marked.data["joinedByUserAt"]).toBeInstanceOf(Date);
        const gone = steps.find((step) => step.op === "device.deleteMany")!.args as { where: Row };
        expect(gone.where).toEqual({ id: { in: [OLD] } });
    });

    it("keeps the name the account gave the device it folds in, when the target had none", async () => {
        named = { id: OLD, customLabel: "Work laptop", customLabelAt: SEEN };
        targetHasCustomLabel = false;
        await joinSessionDevices(ADA, OLD, NEW);
        const update = steps.find((step) => step.op === "device.update")!.args as { data: Row };
        expect(update.data["customLabel"]).toBe("Work laptop");
    });

    it("never overwrites a name the target already has with the one it folds in", async () => {
        named = { id: NEW, customLabel: "Already named", customLabelAt: SEEN };
        targetHasCustomLabel = true;
        await joinSessionDevices(ADA, OLD, NEW);
        const update = steps.find((step) => step.op === "device.update")!.args as { data: Row };
        expect(update.data["customLabel"]).toBeUndefined();
    });
});
