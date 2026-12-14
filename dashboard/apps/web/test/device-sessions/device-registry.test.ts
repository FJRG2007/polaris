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
    prisma: { $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) }
}));

const { noteDeviceAddress, syncAccountDevices } =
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
