/**
 * Blocking, capping and fixing the address of a device, against recorded replies:
 * the undo job is started before the change and canceled after it, the right
 * records are written, nothing is written for a device that must not be cut off,
 * and a fixed address goes through the network's plan like any other reservation.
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
vi.mock("@/lib/host-address", () => ({ getHostLanIp: async () => "192.0.2.2" }));
const view = { devices: [] as unknown[] };
vi.mock("@/lib/router/equipment/inform/service", () => ({ nativeView: async () => view }));
const applied: unknown[] = [];
vi.mock("@/lib/router/equipment/network-service", async (original) => ({
    ...(await original<object>()),
    applyNetworkPlan: async (input: unknown) => {
        applied.push(input);
        return { router: "applied", wifiFailed: [] };
    }
}));

const service = await import("@/lib/router/equipment/service");
const clients = await import("@/lib/router/equipment/clients/service");
const apply = await import("@/lib/router/equipment/clients/apply");

const PC = "AA:11:22:33:44:01";
const ROUTER_MAC = "AA:11:22:33:44:02";
const SERVER = "AA:11:22:33:44:03";

const LEASES = [
    { ".id": "*1", "mac-address": PC, address: "10.99.20.20", dynamic: "true" },
    { ".id": "*2", "mac-address": ROUTER_MAC, address: "192.0.2.1", dynamic: "false" },
    { ".id": "*3", "mac-address": SERVER, address: "192.0.2.2", dynamic: "true" },
    { ".id": "*4", "mac-address": "AA:11:22:33:44:04", address: "10.99.20.21", dynamic: "false" }
];
const ARP = LEASES.map((one) => ({
    address: one.address,
    "mac-address": one["mac-address"],
    interface: "vlan20",
    status: "reachable"
}));

/** A router that answers a change the way RouterOS does, keeping every request. */
function router(raw: unknown[] = [], queues: unknown[] = []) {
    return fx.replay(
        fx.on("GET", "/rest/ip/dhcp-server/lease", { body: LEASES }),
        fx.on("GET", "/rest/ip/arp", { body: ARP }),
        fx.on("GET", "/rest/interface/bridge/host", { body: [] }),
        fx.on("GET", "/rest/ip/firewall/raw", { body: raw }),
        fx.on("GET", "/rest/queue/simple", { body: queues }),
        fx.on("GET", "/rest/ip/firewall/address-list", { body: [] }),
        fx.on("GET", "/rest/system/scheduler", { body: [] }),
        fx.on("POST", "/rest/execute", { body: { ret: "*5" } }),
        fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*5" }] }),
        fx.on("PUT", "/rest/ip/firewall/raw", { body: {} }),
        fx.on("PUT", "/rest/queue/simple", { body: {} }),
        fx.on("DELETE", "/rest/ip/firewall/raw/*A", { body: {} }),
        fx.on("GET", "/rest/system/resource", { body: { version: "7.16" } }),
        fx.on("DELETE", "/rest/system/script/job/*5", { body: {} })
    );
}

const written = (transport: ReturnType<typeof router>) =>
    transport.sent.filter((one) => one.method !== "GET");

const body = (request: { body?: string }) =>
    JSON.parse(request.body ?? "{}") as Record<string, string>;

const PLAN = {
    bridge: "bridge",
    trunkPorts: ["ether5"],
    networks: [
        {
            id: "lan1",
            name: "Office",
            vlan: 20,
            cidr: "10.99.20.0/24",
            gateway: "10.99.20.1",
            dhcp: true,
            role: "trusted",
            internet: true,
            accessPorts: [],
            wifi: null,
            reservations: [{ mac: "AA:11:22:33:44:09", address: "10.99.20.9" }]
        }
    ]
};

beforeEach(() => {
    settings.clear();
    fake.reset();
    view.devices = [];
    applied.length = 0;
    clients.forgetClients(ROUTER_ID);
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
    settings.set(service.planKey(ROUTER_ID), JSON.stringify(PLAN));
});

describe("blocking a device", () => {
    it("starts the undo job, drops the MAC in the raw table, then cancels the job", async () => {
        const transport = router();
        const outcome = await apply.setBlocked(
            { routerId: ROUTER_ID, mac: "aa-11-22-33-44-01", blocked: true },
            transport
        );
        expect(outcome).toBe("applied");
        const sent = written(transport).map((one) => `${one.method} ${one.url.split("/rest")[1]}`);
        expect(sent).toEqual([
            "POST /execute",
            "PUT /ip/firewall/raw",
            "DELETE /system/script/job/*5"
        ]);
        const [job, rule] = written(transport);
        // The undo is what the job runs after its delay.
        expect(body(job!).script).toContain(
            `/ip firewall raw remove [find comment="polaris:client:block:${PC}"]`
        );
        expect(body(rule!)).toMatchObject({
            chain: "prerouting",
            "src-mac-address": PC,
            action: "drop",
            comment: `polaris:client:block:${PC}`
        });
    });

    it("lets it through again by removing the rule, and does nothing when there is none", async () => {
        const rule = {
            ".id": "*A",
            chain: "prerouting",
            "src-mac-address": PC,
            action: "drop",
            comment: `polaris:client:block:${PC}`
        };
        const off = router([rule]);
        await apply.setBlocked({ routerId: ROUTER_ID, mac: PC, blocked: false }, off);
        expect(written(off).map((one) => `${one.method} ${one.url.split("/rest")[1]}`)).toEqual([
            "POST /execute",
            "DELETE /ip/firewall/raw/*A",
            "DELETE /system/script/job/*5"
        ]);
        const idle = router();
        expect(await apply.setBlocked({ routerId: ROUTER_ID, mac: PC, blocked: false }, idle)).toBe(
            "unchanged"
        );
        expect(written(idle)).toEqual([]);
    });

    it("never cuts off the router, the machine Polaris runs on or an access point", async () => {
        view.devices = [{ mac: "aa:11:22:33:44:04", online: true, reading: null }];
        for (const mac of [ROUTER_MAC, SERVER, "AA:11:22:33:44:04"]) {
            const transport = router();
            await expect(
                apply.setBlocked({ routerId: ROUTER_ID, mac, blocked: true }, transport)
            ).rejects.toMatchObject({ code: "clientProtected" });
            expect(written(transport)).toEqual([]);
        }
    });

    it("refuses a device the router does not list, and an input that is not valid", async () => {
        await expect(
            apply.setBlocked(
                { routerId: ROUTER_ID, mac: "AA:11:22:33:44:77", blocked: true },
                router()
            )
        ).rejects.toMatchObject({ code: "missing" });
        await expect(
            apply.setBlocked({ routerId: ROUTER_ID, mac: "nope", blocked: true }, router())
        ).rejects.toThrow();
        await expect(
            apply.setBlocked({ routerId: "not-an-id", mac: PC, blocked: "yes" }, router())
        ).rejects.toThrow();
    });
});

describe("capping a device", () => {
    it("writes a simple queue on its address, upload first", async () => {
        const transport = router();
        await apply.setLimit(
            { routerId: ROUTER_ID, mac: PC, limit: { down: 20, up: 5 } },
            transport
        );
        const [, queue] = written(transport);
        expect(queue!.url.endsWith("/rest/queue/simple")).toBe(true);
        expect(body(queue!)).toMatchObject({
            name: "polaris-aa1122334401",
            target: "10.99.20.20/32",
            "max-limit": "5M/20M",
            comment: `polaris:client:limit:${PC}`
        });
    });

    it("places the cap ahead of a line's smart queue, which would take its traffic first", async () => {
        const smart = {
            ".id": "*S",
            name: "polaris-sqm-ether1",
            target: "ether1",
            "max-limit": "100M/20M",
            comment: "polaris:queue:smart:ether1"
        };
        const transport = router([], [smart]);
        await apply.setLimit(
            { routerId: ROUTER_ID, mac: PC, limit: { down: 20, up: 5 } },
            transport
        );
        const queue = written(transport).find((one) => one.url.endsWith("/rest/queue/simple"));
        expect(body(queue!)).toMatchObject({
            comment: `polaris:client:limit:${PC}`,
            "place-before": "*S"
        });
        expect(written(transport).some((one) => one.url.endsWith("/queue/simple/*S"))).toBe(false);
    });

    it("refuses a speed that is not whole megabits in range", async () => {
        for (const limit of [
            { down: 0, up: 5 },
            { down: 20, up: 99_999 },
            { down: 1.5, up: 5 }
        ])
            await expect(
                apply.setLimit({ routerId: ROUTER_ID, mac: PC, limit }, router())
            ).rejects.toThrow();
    });

    it("refuses a device with no address, and the ones that must not be slowed", async () => {
        await expect(
            apply.setLimit(
                { routerId: ROUTER_ID, mac: SERVER, limit: { down: 20, up: 5 } },
                router()
            )
        ).rejects.toMatchObject({ code: "clientProtected" });
    });
});

describe("a fixed address", () => {
    const input = { routerId: ROUTER_ID, mac: PC, fixed: true };

    it("adds a reservation to the network the address belongs to, through its plan", async () => {
        expect(await apply.setFixed(input, router())).toBe("applied");
        const [call] = applied as { routerId: string; plan: typeof PLAN }[];
        expect(call!.routerId).toBe(ROUTER_ID);
        expect(call!.plan.networks[0]!.reservations).toEqual([
            { mac: "AA:11:22:33:44:09", address: "10.99.20.9" },
            { mac: PC, address: "10.99.20.20" }
        ]);
    });

    it("turns filtering back on only when that was accepted", async () => {
        await apply.setFixed(input, router());
        await apply.setFixed({ ...input, allowFiltering: true }, router());
        expect((applied as { allowFiltering: boolean }[]).map((one) => one.allowFiltering)).toEqual(
            [false, true]
        );
    });

    it("gives the address back by removing only that reservation", async () => {
        const held = {
            ...PLAN,
            networks: [
                {
                    ...PLAN.networks[0]!,
                    reservations: [
                        ...PLAN.networks[0]!.reservations,
                        { mac: PC, address: "10.99.20.20" }
                    ]
                }
            ]
        };
        settings.set(service.planKey(ROUTER_ID), JSON.stringify(held));
        await apply.setFixed({ ...input, fixed: false }, router());
        const [call] = applied as { plan: typeof PLAN }[];
        expect(call!.plan.networks[0]!.reservations).toEqual([
            { mac: "AA:11:22:33:44:09", address: "10.99.20.9" }
        ]);
    });

    it("does nothing when it is already so", async () => {
        expect(await apply.setFixed({ ...input, fixed: false }, router())).toBe("unchanged");
        expect(applied).toEqual([]);
    });

    it("leaves a fixed lease the operator made on the router alone", async () => {
        await expect(
            apply.setFixed({ ...input, mac: "AA:11:22:33:44:04" }, router())
        ).rejects.toMatchObject({ code: "clientAlreadyFixed" });
        expect(applied).toEqual([]);
    });

    it("needs the address to be in a network with DHCP that Polaris manages", async () => {
        settings.set(service.planKey(ROUTER_ID), JSON.stringify({ ...PLAN, networks: [] }));
        await expect(apply.setFixed(input, router())).rejects.toMatchObject({
            code: "clientNoNetwork"
        });
    });

    it("refuses what the networks screen would refuse", async () => {
        const full = {
            ...PLAN,
            networks: [
                {
                    ...PLAN.networks[0]!,
                    // The address the device holds is already promised to another one.
                    reservations: [{ mac: "AA:11:22:33:44:09", address: "10.99.20.20" }]
                }
            ]
        };
        settings.set(service.planKey(ROUTER_ID), JSON.stringify(full));
        await expect(apply.setFixed(input, router())).rejects.toMatchObject({
            code: "clientRefused"
        });
        expect(applied).toEqual([]);
    });
});

/** Last in the file: an unconfirmed change holds the router for the length of its undo window. */
describe("a change that cannot be confirmed", () => {
    it("is reported when the router would not let the change be read back, and keeps it held", async () => {
        const transport = fx.replay(
            fx.on("GET", "/rest/ip/dhcp-server/lease", { body: LEASES }),
            fx.on("GET", "/rest/ip/arp", { body: ARP }),
            fx.on("GET", "/rest/interface/bridge/host", { body: [] }),
            fx.on("GET", "/rest/ip/firewall/raw", { body: [] }),
            fx.on("GET", "/rest/queue/simple", { body: [] }),
            fx.on("GET", "/rest/ip/firewall/address-list", { body: [] }),
            fx.on("GET", "/rest/system/scheduler", { body: [] }),
            fx.on("POST", "/rest/execute", { body: { ret: "*5" } }),
            fx.on("GET", "/rest/system/script/job", { body: [{ ".id": "*5" }] }),
            fx.on("PUT", "/rest/ip/firewall/raw", { body: {} }),
            fx.on("GET", "/rest/system/resource", { status: 401, body: { error: 401 } })
        );
        const input = { routerId: ROUTER_ID, mac: PC, blocked: true };
        await expect(apply.setBlocked(input, transport)).rejects.toMatchObject({
            code: "unconfirmed"
        });
        // The router's own job puts it back; until it has, another change waits.
        await expect(apply.setBlocked(input, router())).rejects.toMatchObject({ code: "locked" });
    });
});
