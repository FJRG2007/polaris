/**
 * The Queues and WireGuard services against a router that keeps what it is sent:
 * the order a smart queue keeps behind the queues that name a host, what each
 * apply leaves alone, and the WireGuard writes taken back or refused before they
 * could cut off a network or a device already connected.
 */

import { statefulRouter } from "./fixtures/stateful-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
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
vi.mock("@/lib/host-address", () => ({ getHostLanIp: async () => "192.0.2.2" }));
vi.mock("@/lib/router/equipment/inform/service", () => ({
    nativeView: async () => ({ devices: [] })
}));

const service = await import("@/lib/router/equipment/service");
const queues = await import("@/lib/router/equipment/queue-service");
const wireguard = await import("@/lib/router/equipment/wireguard-service");

const key = (fill: number) => Buffer.alloc(32, fill).toString("base64");

const SMART = {
    ".id": "*5A",
    name: "polaris-sqm-ether1",
    target: "ether1",
    "max-limit": "100M/20M",
    queue: "polaris-cake/polaris-cake",
    comment: "polaris:queue:smart:ether1"
};
const CAKE = {
    ".id": "*5B",
    name: "polaris-cake",
    kind: "cake",
    comment: "polaris:queue:type:cake"
};
const CAP = {
    ".id": "*5C",
    name: "polaris-aa1122334401",
    target: "10.99.20.20/32",
    "max-limit": "5M/20M",
    comment: "polaris:client:limit:AA:11:22:33:44:01"
};

const custom = (fields: Record<string, unknown> = {}) => ({
    routerId: ROUTER_ID,
    name: "Office",
    targets: ["10.99.30.0/24"],
    down: 50,
    up: 10,
    ...fields
});

const writes = (router: ReturnType<typeof statefulRouter>) =>
    router.sent.filter(
        (one) =>
            one.method !== "GET" &&
            !one.url.includes("/execute") &&
            !one.url.includes("/script/job")
    );

beforeEach(() => {
    settings.clear();
    settings.set(
        service.EQUIPMENT_KEY,
        JSON.stringify([
            {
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
            }
        ])
    );
});

describe("the queue service", () => {
    it("keeps a line's smart queue behind a queue added after it", async () => {
        const router = statefulRouter({ "/queue/simple": [CAP, SMART], "/queue/type": [CAKE] });
        expect(await queues.saveCustom(custom(), router)).toBe("applied");
        expect(router.menus.get("/queue/simple")!.map((one) => one.name)).toEqual([
            CAP.name,
            "Office",
            SMART.name
        ]);
    });

    it("puts the smart queue back when it cannot be added again after a new queue", async () => {
        const router = statefulRouter({ "/queue/simple": [CAP, SMART], "/queue/type": [CAKE] });
        let puts = 0;
        const flaky = async (request: Parameters<typeof router>[0]) => {
            if (request.method === "PUT" && request.url.includes("/queue/simple") && ++puts === 2)
                return {
                    status: 400,
                    cookies: [],
                    header: () => null,
                    text: JSON.stringify({ error: 400, message: "Bad Request", detail: "refused" })
                };
            return router(request);
        };
        await expect(queues.saveCustom(custom(), flaky)).rejects.toBeTruthy();
        expect(router.menus.get("/queue/simple")!.map((one) => one.name)).toEqual([
            CAP.name,
            SMART.name
        ]);
    });

    it("keeps queued traffic off FastTrack while a queue exists, and only then", async () => {
        const fasttrack = { ".id": "*4A", chain: "forward", action: "fasttrack-connection" };
        const router = statefulRouter({
            "/queue/simple": [CAP],
            "/ip/firewall/filter": [fasttrack]
        });
        await queues.saveCustom({ ...custom(), id: "abc123" }, router);
        expect(
            router.menus.get("/ip/firewall/filter")!.map((one) => one.comment ?? one.action)
        ).toEqual(["polaris-queue:fasttrack", "fasttrack-connection"]);
        await queues.removeCustom({ routerId: ROUTER_ID, id: "abc123" }, router);
        expect(router.menus.get("/ip/firewall/filter")).toEqual([fasttrack]);
    });

    it("edits a queue in place, leaving the smart queue where it is", async () => {
        const router = statefulRouter({ "/queue/simple": [CAP, SMART], "/queue/type": [CAKE] });
        await queues.saveCustom({ ...custom(), id: "abc123" }, router);
        const made = router.menus.get("/queue/simple")!.find((one) => one.name === "Office")!;
        const before = writes(router).length;
        await queues.saveCustom({ ...custom({ down: 80 }), id: "abc123" }, router);
        const after = writes(router).slice(before);
        expect(after.map((one) => one.method)).toEqual(["PATCH"]);
        expect(after[0]!.url.endsWith(`/queue/simple/${made[".id"]}`)).toBe(true);
    });

    it("refuses a name another queue on the router already has, writing nothing", async () => {
        const router = statefulRouter({
            "/queue/simple": [{ ".id": "*5D", name: "Office", target: "10.20.30.0/24" }]
        });
        await expect(queues.saveCustom(custom(), router)).rejects.toMatchObject({
            code: "nameTaken"
        });
        expect(writes(router)).toEqual([]);
    });

    it("refuses a queue past the ceiling, writing nothing", async () => {
        const full = Array.from({ length: 128 }, (_, index) => ({
            ".id": `*${(index + 1).toString(16).toUpperCase()}`,
            name: `q${index}`,
            target: "10.20.30.1/32",
            comment: `polaris:queue:simple:q${String(index).padStart(6, "0")}`
        }));
        const router = statefulRouter({ "/queue/simple": full });
        await expect(queues.saveCustom(custom(), router)).rejects.toMatchObject({ code: "limit" });
        expect(writes(router)).toEqual([]);
    });

    it("removes its own queue and the smart queue without touching a device's cap", async () => {
        const router = statefulRouter({ "/queue/simple": [CAP, SMART], "/queue/type": [CAKE] });
        await queues.saveCustom({ ...custom(), id: "abc123" }, router);
        await queues.removeCustom({ routerId: ROUTER_ID, id: "abc123" }, router);
        await queues.saveSmart({ routerId: ROUTER_ID, lines: [] }, router);
        expect(router.menus.get("/queue/simple")!.map((one) => one.name)).toEqual([CAP.name]);
        expect(router.menus.get("/queue/type")!.map((one) => one.name)).toEqual(["polaris-cake"]);
    });
});

const WG = {
    ".id": "*6A",
    name: "wg0",
    "listen-port": "51820",
    "public-key": key(7),
    running: "true",
    disabled: "false"
};
const PEER = {
    ".id": "*6B",
    interface: "wg0",
    "public-key": key(1),
    "allowed-address": "10.99.0.2/32",
    comment: "polaris-wg:peer:Phone"
};
const ADDRESSES = [
    { ".id": "*7A", address: "10.99.0.1/24", interface: "wg0", comment: "polaris-wg:addr:wg0" },
    { ".id": "*7B", address: "10.20.40.1/24", interface: "bridge", dynamic: "false" },
    { ".id": "*7C", address: "198.51.100.40/24", interface: "ether1", dynamic: "true" }
];

const wgRouter = (peers: Record<string, string>[] = [PEER]) =>
    statefulRouter({
        "/interface/wireguard": [WG],
        "/interface/wireguard/peers": [...peers],
        "/ip/address": [...ADDRESSES],
        "/ip/firewall/filter": [
            { ".id": "*8A", chain: "input", action: "accept", protocol: "udp", "dst-port": "51820" }
        ]
    });

describe("the WireGuard service", () => {
    const input = {
        routerId: ROUTER_ID,
        name: "wg1",
        port: 51821,
        address: "10.98.0.1/24",
        openFirewall: true
    };

    it("creates an interface with its address and the rule that lets its port in", async () => {
        const router = wgRouter();
        expect(await wireguard.createInterface(input, router)).toBe("applied");
        expect(router.menus.get("/interface/wireguard")!.map((one) => one.name)).toEqual([
            "wg0",
            "wg1"
        ]);
        expect(router.menus.get("/ip/address")!.at(-1)).toMatchObject({
            address: "10.98.0.1/24",
            interface: "wg1"
        });
        expect(router.menus.get("/ip/firewall/filter")![0]).toMatchObject({
            "dst-port": "51821",
            comment: "polaris-wg:fw:wg1"
        });
    });

    it("places the port rule before the first input rule, never before a dynamic one", async () => {
        const router = wgRouter();
        router.menus.set("/ip/firewall/filter", [
            { ".id": "*80", chain: "forward", action: "passthrough", dynamic: "true" },
            { ".id": "*81", chain: "forward", action: "fasttrack-connection" },
            { ".id": "*8A", chain: "input", action: "accept", protocol: "udp", "dst-port": "51820" }
        ]);
        expect(await wireguard.createInterface(input, router)).toBe("applied");
        const rules = router.menus.get("/ip/firewall/filter")!;
        expect(rules.map((one) => one.comment ?? one[".id"])).toEqual([
            "*80",
            "*81",
            "polaris-wg:fw:wg1",
            "*8A"
        ]);
    });

    it("refuses an address inside a network the router already has, writing nothing", async () => {
        for (const address of ["10.20.40.200/24", "10.20.0.1/16", "10.99.0.9/30"]) {
            const router = wgRouter();
            await expect(
                wireguard.createInterface({ ...input, address }, router)
            ).rejects.toMatchObject({ code: "addressTaken" });
            expect(writes(router)).toEqual([]);
        }
    });

    it("takes the interface back when its address cannot be added", async () => {
        const router = wgRouter();
        router.failing.add("PUT /ip/address");
        await expect(wireguard.createInterface(input, router)).rejects.toMatchObject({
            code: "rejected"
        });
        expect(router.menus.get("/interface/wireguard")!.map((one) => one.name)).toEqual(["wg0"]);
    });

    it("removes an interface with its peers and what Polaris added, and nothing else", async () => {
        const router = wgRouter();
        await wireguard.createInterface(input, router);
        await wireguard.addPeer(
            {
                routerId: ROUTER_ID,
                interface: "wg1",
                label: "Branch",
                publicKey: key(9),
                allowedAddress: ["10.98.0.2/32"]
            },
            router
        );
        await wireguard.removeInterface({ routerId: ROUTER_ID, name: "wg1" }, router);
        expect(router.menus.get("/interface/wireguard")!.map((one) => one.name)).toEqual(["wg0"]);
        expect(router.menus.get("/interface/wireguard/peers")!.map((one) => one[".id"])).toEqual([
            "*6B"
        ]);
        expect(router.menus.get("/ip/address")!.map((one) => one[".id"])).toEqual(
            ADDRESSES.map((one) => one[".id"])
        );
        expect(router.menus.get("/ip/firewall/filter")!.map((one) => one[".id"])).toEqual(["*8A"]);
    });

    it("refuses a peer whose key is already there", async () => {
        const router = wgRouter();
        await expect(
            wireguard.addPeer(
                {
                    routerId: ROUTER_ID,
                    interface: "wg0",
                    label: "Again",
                    publicKey: key(1),
                    allowedAddress: ["10.99.0.3/32"]
                },
                router
            )
        ).rejects.toMatchObject({ code: "duplicate" });
        expect(writes(router)).toEqual([]);
    });

    const device = {
        routerId: ROUTER_ID,
        interface: "wg0",
        label: "Laptop",
        endpoint: "vpn.example.test"
    };

    it("gives a new device the next free address and a config that reaches the LAN", async () => {
        const router = wgRouter();
        const made = await wireguard.addRoadWarrior({ ...device, fullTunnel: false }, router);
        expect(made.address).toBe("10.99.0.3/32");
        expect(made.config).toContain("AllowedIPs = 10.99.0.0/24, 10.20.40.0/24");
        expect(made.config).toContain("Endpoint = vpn.example.test:51820");
        expect(router.menus.get("/interface/wireguard/peers")!.at(-1)).toMatchObject({
            "allowed-address": "10.99.0.3/32"
        });
        const full = await wireguard.addRoadWarrior({ ...device, fullTunnel: true }, router);
        expect(full.config).toContain("AllowedIPs = 0.0.0.0/0");
    });

    it("writes nothing when the peers cannot be read, rather than reuse a peer's address", async () => {
        for (const write of [
            () => wireguard.addRoadWarrior({ ...device, fullTunnel: false }, router),
            () =>
                wireguard.addPeer(
                    {
                        routerId: ROUTER_ID,
                        interface: "wg0",
                        label: "Again",
                        publicKey: key(1),
                        allowedAddress: ["10.99.0.2/32"]
                    },
                    router
                )
        ]) {
            router.sent.length = 0;
            await expect(write()).rejects.toBeDefined();
            expect(writes(router)).toEqual([]);
        }
        expect(router.menus.get("/interface/wireguard/peers")).toEqual([PEER]);
    });

    const router = wgRouter();
    router.failing.add("GET /interface/wireguard/peers");

    it("still shows the interfaces when only the peers cannot be read", async () => {
        const shown = await wireguard.readInterfaces(ROUTER_ID, router);
        expect(shown.map((one) => one.name)).toEqual(["wg0"]);
        expect(shown[0]!.peers).toEqual([]);
    });
});
