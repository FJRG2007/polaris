/**
 * A TV that is off stops answering, and its stored state has to follow: from
 * the second missed read in a row, and with nothing remembered from before a
 * restart.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Where = {
    state?: string | { not: string };
    goneAt?: null;
    OR?: [{ stateAt: null }, { stateAt: { lt: Date } }];
};
type Row = { id: string; state: string; stateAt: Date | null; goneAt: Date | null };

let row: Row;
let status: string;
let silentWhenOff: boolean;
let kind: "unreachable" | "unauthorized";
const observeDevices = vi.fn(async (..._args: unknown[]) => undefined);
const announceDevices = vi.fn((..._args: unknown[]) => undefined);

function found(where: Where): Row[] {
    const state = where.state;
    if (typeof state === "string" ? row.state !== state : state && row.state === state.not)
        return [];
    if (where.goneAt === null && row.goneAt) return [];
    if (where.OR && row.stateAt && row.stateAt >= where.OR[1].stateAt.lt) return [];
    return [row];
}

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: null },
    prisma: {
        placeDevice: {
            findMany: async ({ where }: { where: Where }) => found(where),
            updateMany: async ({ where, data }: { where: Where; data: Partial<Row> }) => {
                const rows = found(where);
                for (const each of rows) Object.assign(each, data);
                return { count: rows.length };
            }
        }
    }
}));
vi.mock("@polaris-app/places/src/lib/device-accounts", () => ({
    listAccounts: async () => [{ id: "tv", connection: "androidtv", label: "TV", status }],
    isConnectable: () => true,
    accountWithCredentials: async () => ({ view: { status }, credentials: {} }),
    driverFor: () => ({
        silentWhenOff,
        list: async () => {
            const { DriverError } = await import("@polaris-app/places/src/lib/drivers/contract");
            throw new DriverError("The TV did not answer.", kind);
        }
    }),
    accountFailed: async () => void (status = kind)
}));
vi.mock("@polaris-app/places/src/lib/device-live", () => ({
    announceDevices,
    announceAccounts: () => undefined,
    hasListeners: () => false
}));
vi.mock("@polaris-app/places/src/lib/litter-alerts", () => ({}));
vi.mock("@polaris-app/places/src/lib/readings", () => ({ recordReadings: async () => undefined }));
vi.mock("@polaris-app/places/src/lib/automation-runtime", () => ({
    observePresses: async () => undefined,
    observeDevices
}));
vi.mock("@polaris/app-host", () => ({ host: { accessGrants: {} } }));

const { syncDevices } = await import("@polaris-app/places/src/lib/devices");
const read = () => syncDevices("install");

beforeEach(() => {
    row = {
        id: "device",
        state: "on",
        stateAt: new Date(Date.now() - 60_000),
        goneAt: null,
        kind: "tv",
        labels: []
    } as Row;
    status = "ok";
    silentWhenOff = true;
    kind = "unreachable";
    vi.clearAllMocks();
});

describe("a TV that stops answering", () => {
    it("is left as it was by one missed read, and written as off by the next", async () => {
        await read();
        expect(row.state).toBe("on");
        expect(observeDevices).not.toHaveBeenCalled();
        const second = await read();
        expect(second.failed).toEqual(["tv"]);
        expect(row.state).toBe("off");
        expect(announceDevices).toHaveBeenCalledTimes(1);
        await read();
        expect(observeDevices).toHaveBeenCalledTimes(1);
    });

    it("is not written over a command that landed moments ago", async () => {
        status = "unreachable";
        row.stateAt = new Date();
        await read();
        expect(row.state).toBe("on");
    });

    it("is left alone when it refused, or when silence says nothing about it", async () => {
        status = "unreachable";
        silentWhenOff = false;
        await read();
        silentWhenOff = true;
        kind = "unauthorized";
        await read();
        expect(row.state).toBe("on");
    });
});
