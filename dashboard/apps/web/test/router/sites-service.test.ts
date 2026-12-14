/**
 * The first read of the sites on an install that already has routers: one
 * "Home" site holds the machine with a plan and the equipment, written once,
 * with every key those routers already had left exactly as it was. A gateway
 * that is one of those routers is not listed twice.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const HOST_ID = "0190f1c2-0000-7000-8000-0000000000b1";
const EQUIPMENT_ID = "0190f1c2-0000-7000-8000-0000000000c1";

const store = new Map<string, string>();
const writes: string[] = [];
vi.mock("@/lib/setting-store", () => ({
    getSetting: vi.fn(async (key: string) => store.get(key) ?? null),
    setSetting: vi.fn(async (key: string, value: string | null) => {
        writes.push(key);
        if (value === null) store.delete(key);
        else store.set(key, value);
    }),
    swapSetting: vi.fn(async (key: string, expected: string | null, value: string) => {
        if ((store.get(key) ?? null) !== expected) return false;
        writes.push(key);
        store.set(key, value);
        return true;
    })
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        setting: {
            findMany: vi.fn(async () =>
                [...store]
                    .filter(([key]) => key.startsWith("router.plan."))
                    .map(([key, value]) => ({ key, value }))
            )
        },
        host: {
            findMany: vi.fn(async () => [{ id: HOST_ID, name: "fixture-pi", address: "192.0.2.5" }])
        }
    }
}));
vi.mock("@/lib/router/equipment/service", () => ({
    storedEquipment: vi.fn(async () => [
        {
            id: EQUIPMENT_ID,
            kind: "routeros",
            name: "Core router",
            host: "10.0.0.1",
            managed: false
        }
    ])
}));
vi.mock("@/lib/own-networks", () => ({
    readOwnNetworks: vi.fn(async () => ({ networks: ["10.0.0.5/24"], routers: ["10.0.0.1"] }))
}));
vi.mock("@/lib/router/discovery/service", () => ({ readNeighbors: vi.fn(async () => []) }));

const { readSitesView, reportGateway } = await import("@/lib/router/sites-service");

const PLAN = JSON.stringify({ wans: [], lans: [], forwards: [] });

beforeEach(() => {
    store.clear();
    writes.length = 0;
    store.set(`router.plan.${HOST_ID}`, PLAN);
    store.set("router.equipment", "[]");
});

describe("readSitesView", () => {
    it("puts the routers there already are on a Home site, and changes nothing of theirs", async () => {
        const view = await readSitesView("owner-1", "Home");
        expect(view.sites).toHaveLength(1);
        expect(view.sites[0]?.name).toBe("Home");
        const home = view.sites[0]!.id;
        expect(view.routers.map(({ ref, siteId }) => [ref, siteId])).toEqual([
            [`host:${HOST_ID}`, home],
            [`equipment:${EQUIPMENT_ID}`, home]
        ]);
        // This server's gateway is the MikroTik already listed: not a second router.
        expect(view.routers.some(({ kind }) => kind === "gateway")).toBe(false);
        expect(writes).toEqual(["router.sites"]);
        expect(store.get(`router.plan.${HOST_ID}`)).toBe(PLAN);
        expect(store.get("router.equipment")).toBe("[]");

        writes.length = 0;
        const again = await readSitesView("owner-1", "Home");
        expect(again.sites[0]?.id).toBe(home);
        expect(writes).toEqual([]);
    });

    it("keeps an unreadable value aside before starting again", async () => {
        store.set("router.sites", "{broken");
        await readSitesView("owner-1", "Home");
        expect(store.get("router.sites.unreadable")).toBe("{broken");
        expect(JSON.parse(store.get("router.sites")!).sites).toHaveLength(1);
    });
});

describe("reportGateway", () => {
    it("adds a server's gateway as a router once the sites exist", async () => {
        await reportGateway({ address: "192.168.50.1", mac: null, by: HOST_ID });
        expect(store.has("router.sites")).toBe(false);
        await readSitesView("owner-1", "Home");
        await reportGateway({ address: "192.168.50.1", mac: "02:00:5e:00:00:32", by: HOST_ID });
        const view = await readSitesView("owner-1", "Home");
        const gateway = view.routers.find(({ kind }) => kind === "gateway");
        expect(gateway).toMatchObject({
            ref: "gateway:02:00:5e:00:00:32",
            address: "192.168.50.1",
            siteId: view.sites[0]!.id,
            seenBy: 1
        });
    });
});
