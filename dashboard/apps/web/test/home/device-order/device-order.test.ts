/** A person's device order: merged per room, pruned, and theirs per place. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import * as order from "@polaris-app/places/src/lib/device-order";

type Row = Record<string, any>;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const key = (n: number) => `device:${id(n)}`;

let rows = new Map<string, string[]>();
let existing = new Set<string>();

const rowKey = (where: Row) => {
    const at = where.userId_installedAppId_placeId;
    return `${at.userId}/${at.installedAppId}/${at.placeId}`;
};
const found = {
    findMany: async ({ where }: Row) =>
        where.id.in.filter((one: string) => existing.has(one)).map((one: string) => ({ id: one }))
};

vi.mock("@polaris/db", () => ({
    prisma: {
        placeDevice: found,
        camera: found,
        ups: found,
        storageConnection: found,
        placeDeviceOrder: {
            findUnique: async ({ where }: Row) => {
                const targets = rows.get(rowKey(where));
                return targets ? { targets } : null;
            },
            upsert: async ({ where, create }: Row) => {
                rows.set(rowKey(where), create.targets);
            }
        }
    }
}));

const store = await import("@polaris-app/places/src/lib/device-order-store");
const where = { userId: "me", installedAppId: "install", placeId: "house" };

beforeEach(() => {
    rows = new Map();
    existing = new Set([1, 2, 3, 4].map(id));
});

describe("saving an order", () => {
    it("keeps another room where it was when one room moves", async () => {
        await store.saveDeviceOrder(where, [key(1), key(2)]);
        await store.saveDeviceOrder(where, [key(3), key(4)]);
        await store.saveDeviceOrder(where, [key(2), key(1)]);
        expect(await store.readDeviceOrder(where)).toEqual([key(2), key(1), key(3), key(4)]);
    });

    it("drops what no longer exists", async () => {
        await store.saveDeviceOrder(where, [key(1), key(2), key(3)]);
        existing.delete(id(2));
        await store.saveDeviceOrder(where, [key(3), key(1)]);
        expect(await store.readDeviceOrder(where)).toEqual([key(3), key(1)]);
    });

    it("is one person's, for one place", async () => {
        await store.saveDeviceOrder(where, [key(2), key(1)]);
        expect(await store.readDeviceOrder({ ...where, userId: "other" })).toEqual([]);
        expect(await store.readDeviceOrder({ ...where, placeId: "cabin" })).toEqual([]);
    });
});

describe("drawing an order", () => {
    it("puts what was never arranged after what was, in its own order", () => {
        expect(order.applyOrder(["a", "b", "c", "d"], (one) => one, ["c", "a"])).toEqual([
            "c",
            "a",
            "b",
            "d"
        ]);
    });

    it("moves by drop and by one step, and stops at the ends", () => {
        expect(order.moveKey(["a", "b", "c"], "a", "c")).toEqual(["b", "c", "a"]);
        expect(order.stepKey(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
        expect(order.stepKey(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
        expect(order.stepKey(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
    });
});
