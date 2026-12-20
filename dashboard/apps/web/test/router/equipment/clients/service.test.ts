/**
 * Reading a router's devices end to end against recorded replies: the three menus
 * read, the access points' clients added, what Polaris keeps (names, first and last
 * seen), a menu the router refuses, and the list a screen asks for page by page.
 */

import * as fx from "../fixtures/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
const fake = await vi.hoisted(async () => (await import("./known-db")).knownDb());
vi.mock("@polaris/db", () => ({ prisma: fake.prisma }));
const ROUTER_ID = "0b6f1c0e-5a3d-4c1e-9d7a-2f4b8c6d1e90";

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => {
        if (value === null) settings.delete(key);
        else settings.set(key, value);
    }
}));
vi.mock("@/lib/tls/managed-certificates", () => ({
    sealText: (value: string) => `sealed:${Buffer.from(value).toString("base64")}`,
    openText: (stored: string | null) =>
        stored?.startsWith("sealed:") ? Buffer.from(stored.slice(7), "base64").toString() : null
}));
const view = { devices: [] as unknown[] };
vi.mock("@/lib/router/equipment/inform/service", () => ({ nativeView: async () => view }));

const service = await import("@/lib/router/equipment/service");
const clients = await import("@/lib/router/equipment/clients/service");
const store = await import("@/lib/router/equipment/clients/known-store");

const NOW = Date.parse("2026-12-16T12:00:00.000Z");

const LEASES = [
    {
        ".id": "*1",
        "mac-address": "B8:27:EB:00:00:01",
        address: "192.0.2.20",
        "host-name": "kitchen-pi",
        dynamic: "false",
        status: "bound"
    },
    {
        ".id": "*2",
        "mac-address": "AA:11:22:33:44:01",
        address: "192.0.2.21",
        "host-name": "laptop",
        dynamic: "true",
        status: "bound"
    },
    {
        ".id": "*3",
        "mac-address": "AA:11:22:33:44:02",
        address: "192.0.2.22",
        dynamic: "true",
        status: "waiting",
        "last-seen": "2d"
    }
];
const ARP = [
    {
        address: "192.0.2.20",
        "mac-address": "B8:27:EB:00:00:01",
        interface: "bridge",
        status: "reachable"
    }
];
const HOSTS = [
    { "mac-address": "B8:27:EB:00:00:01", "on-interface": "ether4", vid: "1", local: "false" },
    { "mac-address": "AA:11:22:33:44:01", "on-interface": "ether5", vid: "1", local: "false" }
];

function replies(refuse: string[] = []) {
    const route = (path: string, body: unknown) =>
        refuse.includes(path)
            ? fx.on("GET", path, { status: 403, body: { error: 403, message: "Forbidden" } })
            : fx.on("GET", path, { body });
    return fx.replay(
        route("/rest/ip/dhcp-server/lease", LEASES),
        route("/rest/ip/arp", ARP),
        route("/rest/interface/bridge/host", HOSTS),
        route("/rest/ip/firewall/raw", []),
        route("/rest/queue/simple", [])
    );
}

async function addRouter(): Promise<void> {
    const entry = {
        id: ROUTER_ID,
        kind: "routeros",
        name: "Core router",
        host: "192.0.2.1",
        port: 443,
        scheme: "https",
        username: "admin",
        sealedPassword: `sealed:${Buffer.from("pw").toString("base64")}`,
        site: "default",
        fingerprint: null,
        unifiOs: false,
        managed: false,
        addedAt: "2026-12-01T00:00:00.000Z"
    };
    settings.set(service.EQUIPMENT_KEY, JSON.stringify([entry]));
}

beforeEach(async () => {
    settings.clear();
    fake.reset();
    view.devices = [];
    clients.forgetClients(ROUTER_ID);
    await addRouter();
});

describe("listClients", () => {
    it("joins the router's three menus into one list", async () => {
        const list = await clients.listClients(ROUTER_ID, {}, { transport: replies(), now: NOW });
        expect(list.matching).toBe(3);
        expect(list.online).toBe(2);
        expect(list.limited).toBe(false);
        const pi = list.items.find((one) => one.mac === "B8:27:EB:00:00:01")!;
        expect(pi).toMatchObject({
            name: "kitchen-pi",
            vendor: "Raspberry Pi",
            fixed: true,
            online: true,
            path: { kind: "wired", port: "ether4" }
        });
        const gone = list.items.find((one) => one.mac === "AA:11:22:33:44:02")!;
        expect(gone).toMatchObject({ online: false, lastSeen: "2026-12-14T12:00:00.000Z" });
    });

    it("asks the router for nothing but the fields it reads", async () => {
        const transport = replies();
        await clients.listClients(ROUTER_ID, {}, { transport, now: NOW });
        const asked = transport.sent.map((one) => one.url);
        expect(asked.every((url) => url.includes("proplist="))).toBe(true);
        expect(transport.sent.every((one) => one.method === "GET")).toBe(true);
    });

    it("adds the clients Polaris's own access points hold", async () => {
        view.devices = [
            {
                mac: "aa:00:00:00:00:01",
                online: true,
                reading: {
                    name: "Hall AP",
                    model: "U6",
                    stations: [
                        {
                            mac: "aa:11:22:33:44:03",
                            name: "tablet",
                            ip: "192.0.2.23",
                            ssid: "Home",
                            band: "2.4",
                            signal: -70,
                            bytes: 10
                        }
                    ]
                }
            },
            {
                mac: "aa:00:00:00:00:02",
                online: false,
                reading: { name: "Away AP", model: "U6", stations: [{ mac: "aa:11:22:33:44:09" }] }
            }
        ];
        const list = await clients.listClients(
            ROUTER_ID,
            { via: "wifi" },
            { transport: replies(), now: NOW }
        );
        expect(list.items).toHaveLength(1);
        expect(list.items[0]).toMatchObject({
            name: "tablet",
            path: { kind: "wifi", ap: "Hall AP", ssid: "Home", band: "2.4", signal: -70 }
        });
    });

    it("lists what the other menus tell when one is refused, and says it is partial", async () => {
        const list = await clients.listClients(
            ROUTER_ID,
            {},
            { transport: replies(["/rest/interface/bridge/host"]), now: NOW }
        );
        expect(list.limited).toBe(true);
        expect(list.matching).toBe(3);
    });

    it("refuses with the router's own reason when every menu is refused", async () => {
        const transport = replies([
            "/rest/ip/dhcp-server/lease",
            "/rest/ip/arp",
            "/rest/interface/bridge/host",
            "/rest/ip/firewall/raw",
            "/rest/queue/simple"
        ]);
        await expect(
            clients.listClients(ROUTER_ID, {}, { transport, now: NOW })
        ).rejects.toMatchObject({ code: "forbidden" });
    });

    it("refuses a query that is not valid, and a router that is not a router", async () => {
        await expect(clients.listClients(ROUTER_ID, { limit: "9999" })).rejects.toThrow();
        await expect(
            clients.listClients(
                "5f1a2b3c-0000-4000-8000-000000000000",
                {},
                { transport: replies() }
            )
        ).rejects.toMatchObject({ code: "missing" });
    });

    it("holds the merged list a moment, so paging does not read the router again", async () => {
        const transport = replies();
        await clients.listClients(ROUTER_ID, {}, { transport, now: NOW });
        const reads = transport.sent.length;
        await clients.listClients(ROUTER_ID, { limit: "1" }, { transport, now: NOW + 2_000 });
        expect(transport.sent.length).toBe(reads);
        // Older than that, the last list is still answered at once and the router is read behind it.
        const stale = await clients.listClients(ROUTER_ID, {}, { transport, now: NOW + 20_000 });
        expect(stale.readAt).toBe(new Date(NOW).toISOString());
        await vi.waitFor(() => expect(transport.sent.length).toBe(reads * 2));
        // Past ten minutes nothing stale is shown: the read is waited for.
        const old = await clients.listClients(ROUTER_ID, {}, { transport, now: NOW + 3_600_000 });
        expect(old.readAt).toBe(new Date(NOW + 3_600_000).toISOString());
    });

    it("pages by cursor with the first page's read", async () => {
        const transport = replies();
        const first = await clients.listClients(ROUTER_ID, { limit: "2" }, { transport, now: NOW });
        expect(first.items).toHaveLength(2);
        expect(first.next).not.toBeNull();
        const second = await clients.listClients(
            ROUTER_ID,
            { limit: "2", cursor: first.next },
            { transport, now: NOW }
        );
        expect(second.items).toHaveLength(1);
        expect(second.next).toBeNull();
    });
});

describe("what Polaris keeps", () => {
    const kept = () =>
        Object.fromEntries(
            fake.known.map((row) => [
                row.mac as string,
                {
                    name: row.name as string,
                    firstSeen: (row.firstSeen as Date).toISOString(),
                    lastSeen: (row.lastSeen as Date).toISOString()
                }
            ])
        ) as Record<string, { name: string; firstSeen: string; lastSeen: string }>;

    it("remembers when an online device was first seen, and not an offline one", async () => {
        await clients.listClients(ROUTER_ID, {}, { transport: replies(), now: NOW });
        expect(Object.keys(kept()).sort()).toEqual(["AA:11:22:33:44:01", "B8:27:EB:00:00:01"]);
        expect(kept()["B8:27:EB:00:00:01"]).toMatchObject({
            name: "",
            firstSeen: "2026-12-16T12:00:00.000Z"
        });
    });

    it("moves last seen forward only once a minute", async () => {
        await clients.listClients(ROUTER_ID, {}, { transport: replies(), now: NOW });
        const later = NOW + 30_000;
        await clients.listClients(ROUTER_ID, {}, { transport: replies(), now: later, fresh: true });
        expect(kept()["B8:27:EB:00:00:01"]!.lastSeen).toBe("2026-12-16T12:00:00.000Z");
        const muchLater = NOW + 120_000;
        await clients.listClients(
            ROUTER_ID,
            {},
            { transport: replies(), now: muchLater, fresh: true }
        );
        expect(kept()["B8:27:EB:00:00:01"]).toMatchObject({
            firstSeen: "2026-12-16T12:00:00.000Z",
            lastSeen: "2026-12-16T12:02:00.000Z"
        });
    });

    it("shows a device that went away with the time it was last seen", async () => {
        await clients.listClients(ROUTER_ID, {}, { transport: replies(), now: NOW });
        const gone = fx.replay(
            fx.on("GET", "/rest/ip/dhcp-server/lease", { body: [] }),
            fx.on("GET", "/rest/ip/arp", { body: [] }),
            fx.on("GET", "/rest/interface/bridge/host", { body: [] }),
            fx.on("GET", "/rest/ip/firewall/raw", { body: [] }),
            fx.on("GET", "/rest/queue/simple", { body: [] })
        );
        const list = await clients.listClients(
            ROUTER_ID,
            { online: "offline" },
            { transport: gone, now: NOW + 3_600_000, fresh: true }
        );
        expect(list.items.map((one) => one.mac)).toEqual([
            "AA:11:22:33:44:01",
            "B8:27:EB:00:00:01"
        ]);
        expect(list.items[0]).toMatchObject({
            online: false,
            firstSeen: "2026-12-16T12:00:00.000Z",
            lastSeen: "2026-12-16T12:00:00.000Z"
        });
    });
});

describe("renameClient", () => {
    it("shows the name in the list, in any notation of the MAC", async () => {
        await clients.renameClient(
            { routerId: ROUTER_ID, mac: "aa-11-22-33-44-01", name: "  Ana's laptop  " },
            NOW
        );
        const list = await clients.listClients(ROUTER_ID, {}, { transport: replies(), now: NOW });
        expect(list.items.find((one) => one.mac === "AA:11:22:33:44:01")).toMatchObject({
            name: "Ana's laptop",
            customName: "Ana's laptop",
            hostName: "laptop"
        });
    });

    it("keeps a name through the reads that follow", async () => {
        await clients.renameClient(
            { routerId: ROUTER_ID, mac: "AA:11:22:33:44:01", name: "Desk" },
            NOW
        );
        await clients.listClients(ROUTER_ID, {}, { transport: replies(), now: NOW + 120_000 });
        expect(fake.known.find((row) => row.mac === "AA:11:22:33:44:01")!.name).toBe("Desk");
    });

    it("clears the name with an empty one", async () => {
        const input = { routerId: ROUTER_ID, mac: "AA:11:22:33:44:01" };
        await clients.renameClient({ ...input, name: "Desk" }, NOW);
        await clients.renameClient({ ...input, name: "" }, NOW);
        const list = await clients.listClients(ROUTER_ID, {}, { transport: replies(), now: NOW });
        expect(list.items.find((one) => one.mac === input.mac)!.customName).toBe("");
    });

    it("refuses a name or address that is not valid", async () => {
        const base = { routerId: ROUTER_ID, mac: "AA:11:22:33:44:01", name: "ok" };
        await expect(clients.renameClient({ ...base, mac: "nope" })).rejects.toThrow();
        await expect(clients.renameClient({ ...base, name: "x".repeat(65) })).rejects.toThrow();
        await expect(clients.renameClient({ ...base, name: "a\u0007b" })).rejects.toThrow();
    });
});

describe("the devices kept in the database", () => {
    const stamp = (index: number) => new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString();
    const macOf = (index: number) => {
        const hex = index.toString(16).padStart(8, "0");
        return `AA:${hex.slice(0, 2)}:${hex.slice(2, 4)}:${hex.slice(4, 6)}:${hex.slice(6)}:00`;
    };

    it("keeps far more devices than the old document did, and pages them by cursor", async () => {
        const total = 5000;
        await fake.prisma.routerKnownClient.createMany({
            data: Array.from({ length: total }, (_, index) => ({
                routerId: ROUTER_ID,
                mac: macOf(index),
                name: index % 2 === 0 ? `device ${index}` : "",
                firstSeen: new Date(stamp(index)),
                lastSeen: new Date(stamp(index))
            }))
        });
        const seen: string[] = [];
        let cursor = "";
        let pages = 0;
        do {
            const page = await store.pageKnown(ROUTER_ID, { cursor, limit: 200 });
            seen.push(...page.items.map((one) => one.mac));
            cursor = page.next ?? "";
            pages += 1;
        } while (cursor !== "");
        expect(pages).toBe(25);
        expect(new Set(seen).size).toBe(total);
        // Newest first.
        expect(seen[0]).toBe(macOf(total - 1));
    });

    it("filters in the query: named devices, and a search", async () => {
        await fake.prisma.routerKnownClient.createMany({
            data: [
                ["AA:00:00:00:00:01", "Desk"],
                ["AA:00:00:00:00:02", ""],
                ["BB:00:00:00:00:03", "Kitchen desk"]
            ].map(([mac, name], index) => ({
                routerId: ROUTER_ID,
                mac,
                name,
                firstSeen: new Date(stamp(index)),
                lastSeen: new Date(stamp(index))
            }))
        });
        const named = await store.pageKnown(ROUTER_ID, { named: true });
        expect(named.items.map((one) => one.mac).sort()).toEqual([
            "AA:00:00:00:00:01",
            "BB:00:00:00:00:03"
        ]);
        const found = await store.pageKnown(ROUTER_ID, { q: "desk" });
        expect(found.items).toHaveLength(2);
        const byMac = await store.pageKnown(ROUTER_ID, { q: "aa:00" });
        expect(byMac.items).toHaveLength(2);
    });

    it("copies the old document in on first read, keeps every name, and then drops it", async () => {
        settings.set(
            service.clientsKey(ROUTER_ID),
            JSON.stringify({
                "AA:11:22:33:44:01": {
                    name: "Ana's laptop",
                    firstSeen: "2026-01-01T00:00:00.000Z",
                    lastSeen: "2026-02-01T00:00:00.000Z"
                },
                "AA:11:22:33:44:09": {
                    name: "",
                    firstSeen: "2026-01-02T00:00:00.000Z",
                    lastSeen: "2026-01-03T00:00:00.000Z"
                }
            })
        );
        const known = await store.readKnown(ROUTER_ID);
        expect(known["AA:11:22:33:44:01"]).toEqual({
            name: "Ana's laptop",
            firstSeen: "2026-01-01T00:00:00.000Z",
            lastSeen: "2026-02-01T00:00:00.000Z"
        });
        expect(Object.keys(known)).toHaveLength(2);
        expect(settings.has(service.clientsKey(ROUTER_ID))).toBe(false);
        // A second read finds the same, from the table.
        expect(Object.keys(await store.readKnown(ROUTER_ID))).toHaveLength(2);
    });

    it("leaves an old document it cannot read where it is", async () => {
        settings.set(service.clientsKey(ROUTER_ID), "{not json");
        expect(await store.readKnown(ROUTER_ID)).toEqual({});
        expect(settings.get(service.clientsKey(ROUTER_ID))).toBe("{not json");
    });

    it("does not let the old document override a name already in the table", async () => {
        await store.renameKnown(ROUTER_ID, "AA:11:22:33:44:01", "Desk", NOW);
        settings.set(
            service.clientsKey(ROUTER_ID),
            JSON.stringify({
                "AA:11:22:33:44:01": {
                    name: "Old name",
                    firstSeen: "2026-01-01T00:00:00.000Z",
                    lastSeen: "2026-02-01T00:00:00.000Z"
                }
            })
        );
        expect((await store.readKnown(ROUTER_ID))["AA:11:22:33:44:01"]!.name).toBe("Desk");
    });

    it("records the addresses a device held, as a history", async () => {
        await clients.listClients(ROUTER_ID, {}, { transport: replies(), now: NOW });
        const history = await store.addressHistory(ROUTER_ID, "B8:27:EB:00:00:01");
        expect(history.map((one) => one.address)).toEqual(["192.0.2.20"]);
        expect(fake.upserts.length).toBeGreaterThan(0);
    });
});

describe("seenChanges on the internet side", () => {
    const NOW = Date.parse("2026-12-16T12:00:00.000Z");
    const mac = "B8:27:EB:00:00:09";
    const was = {
        name: "",
        firstSeen: "2026-01-01T00:00:00.000Z",
        lastSeen: "2026-01-02T00:00:00.000Z"
    };
    const seen = (line: boolean) => ({ mac, online: true, line, ips: [] }) as never;
    const none = { fresh: [], due: [], marked: [], cleared: [] };

    it("never saves a device first seen on the line", () => {
        expect(store.seenChanges({}, [seen(true)], NOW)).toEqual(none);
    });

    it("marks a device saved before the line was told apart, so it stays hidden once gone", () => {
        expect(store.seenChanges({ [mac]: was }, [seen(true)], NOW)).toEqual({
            ...none,
            marked: [mac]
        });
        expect(store.seenChanges({ [mac]: { ...was, line: true } }, [seen(true)], NOW)).toEqual(
            none
        );
    });

    it("drops the mark once it turns up inside", () => {
        expect(store.seenChanges({ [mac]: { ...was, line: true } }, [seen(false)], NOW)).toEqual({
            ...none,
            cleared: [mac]
        });
    });

    it("keeps the mark in the database and clears it with the new last-seen", async () => {
        fake.reset();
        const inside = { ...seen(false), mac: "B8:27:EB:00:00:0A" };
        await store.recordSeen(ROUTER_ID, {}, [seen(true), inside], NOW);
        expect(Object.keys(await store.readKnown(ROUTER_ID))).toEqual(["B8:27:EB:00:00:0A"]);
    });
});
