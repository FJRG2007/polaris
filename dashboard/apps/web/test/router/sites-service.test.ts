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

const { readNeighbors } = await import("@/lib/router/discovery/service");
const { prisma } = await import("@polaris/db");
const { isSameRouter, moveRouter, placeNewRouter, readSitesView, reportGateway } =
    await import("@/lib/router/sites-service");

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

describe("a gateway at a listed router's address", () => {
    it("is listed when its MAC says it is another router", async () => {
        vi.mocked(readNeighbors).mockResolvedValue([
            { address: "10.0.0.1", mac: "02:00:5e:00:00:01" }
        ]);
        await readSitesView("owner-1", "Home");
        await reportGateway({ address: "10.0.0.1", mac: "02:00:5e:00:00:99", by: HOST_ID });
        await reportGateway({ address: "10.0.0.1", mac: "02:00:5e:00:00:01", by: HOST_ID });
        const view = await readSitesView("owner-1", "Home");
        vi.mocked(readNeighbors).mockResolvedValue([]);
        expect(view.routers.filter(({ kind }) => kind === "gateway").map(({ mac }) => mac)).toEqual(
            ["02:00:5e:00:00:99"]
        );
        expect(view.routers.find(({ kind }) => kind === "routeros")?.mac).toBe("02:00:5e:00:00:01");
    });
});

describe("a host router in another house", () => {
    it("takes no MAC from this server's neighbors for an address outside its LAN", async () => {
        vi.mocked(readNeighbors).mockResolvedValue([
            { address: "192.0.2.5", mac: "02:00:5e:00:00:07" },
            { address: "10.0.0.1", mac: "02:00:5e:00:00:01" }
        ]);
        const view = await readSitesView("owner-1", "Home");
        vi.mocked(readNeighbors).mockResolvedValue([]);
        expect(view.routers.find(({ kind }) => kind === "host")?.mac).toBeNull();
        expect(view.routers.find(({ kind }) => kind === "routeros")?.mac).toBe("02:00:5e:00:00:01");
    });

    it("takes its MAC when it is reached on this server's own LAN", async () => {
        const hosts = vi.mocked(prisma.host.findMany).getMockImplementation()!;
        vi.mocked(prisma.host.findMany).mockResolvedValue([
            { id: HOST_ID, name: "fixture-pi", address: "10.0.0.7" }
        ] as never);
        vi.mocked(readNeighbors).mockResolvedValue([
            { address: "10.0.0.7", mac: "02:00:5e:00:00:07" }
        ]);
        const view = await readSitesView("owner-1", "Home");
        vi.mocked(readNeighbors).mockResolvedValue([]);
        vi.mocked(prisma.host.findMany).mockImplementation(hosts);
        expect(view.routers.find(({ kind }) => kind === "host")?.mac).toBe("02:00:5e:00:00:07");
    });
});

describe("moveRouter", () => {
    it("refuses a router the caller does not have", async () => {
        const view = await readSitesView("owner-1", "Home");
        const site = view.sites[0]!.id;
        writes.length = 0;
        await expect(
            moveRouter("owner-1", "Home", "host:0190f1c2-0000-7000-8000-0000000000ff", site)
        ).rejects.toMatchObject({ name: "SiteRefusal", code: "unknownRouter" });
        await expect(
            moveRouter("owner-1", "Home", "gateway:02:00:5e:00:00:55", site)
        ).rejects.toMatchObject({ code: "unknownRouter" });
        expect(writes).toEqual([]);
        const moved = await moveRouter("owner-1", "Home", `host:${HOST_ID}`, site);
        expect(moved.routers.find(({ kind }) => kind === "host")?.siteId).toBe(site);
    });
});

describe("placeNewRouter", () => {
    const OFFICE = "0190f1c2-0000-7000-8000-0000000000a2";

    function withOffice() {
        const stored = JSON.parse(store.get("router.sites")!) as {
            sites: { id: string; name: string; createdAt: string }[];
        };
        stored.sites.push({ id: OFFICE, name: "Office", createdAt: stored.sites[0]!.createdAt });
        store.set("router.sites", JSON.stringify(stored));
    }

    it("leaves a router already on the first site where it is", async () => {
        await readSitesView("owner-1", "Home");
        withOffice();
        await placeNewRouter("owner-1", "Home", `host:${HOST_ID}`, OFFICE);
        const view = await readSitesView("owner-1", "Home");
        expect(view.routers.find(({ kind }) => kind === "host")?.siteId).toBe(view.sites[0]!.id);
    });

    it("puts a router no site held yet on the site chosen", async () => {
        await readSitesView("owner-1", "Home");
        withOffice();
        const fresh = "0190f1c2-0000-7000-8000-0000000000b2";
        store.set(`router.plan.${fresh}`, PLAN);
        vi.mocked(prisma.host.findMany).mockResolvedValueOnce([
            { id: HOST_ID, name: "fixture-pi", address: "192.0.2.5" },
            { id: fresh, name: "fixture-pi-2", address: "192.0.2.6" }
        ] as never);
        await placeNewRouter("owner-1", "Home", `host:${fresh}`, OFFICE);
        const state = JSON.parse(store.get("router.sites")!) as {
            members: Record<string, string>;
        };
        expect(state.members[`host:${fresh}`]).toBe(OFFICE);
        expect(state.members[`host:${HOST_ID}`]).not.toBe(OFFICE);
    });
});

describe("isSameRouter", () => {
    const local = ["192.168.1.1", "192.0.2.5"];

    it("tells the same address in another house apart by its MAC", () => {
        const gateway = { address: "192.168.1.1", mac: "aa:bb:cc:00:11:22" };
        expect(isSameRouter(gateway, "aa:bb:cc:00:11:99", local)).toBe(false);
        expect(isSameRouter(gateway, "aa:bb:cc:00:11:22", ["10.9.9.9"])).toBe(true);
    });

    it("falls back to the address when either MAC is unknown", () => {
        expect(
            isSameRouter({ address: "192.168.1.1", mac: null }, "aa:bb:cc:00:11:22", local)
        ).toBe(true);
        expect(
            isSameRouter({ address: "192.168.1.1", mac: "aa:bb:cc:00:11:22" }, null, local)
        ).toBe(true);
        expect(isSameRouter({ address: "192.168.7.1", mac: null }, null, local)).toBe(false);
    });
});
