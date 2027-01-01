/**
 * Several devices changed in one go, against recorded replies: one write for all,
 * what must not be cut off left out with its reason, and only an administrator may.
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
const admin = { allowed: true };
const audits: unknown[] = [];
vi.mock("@/lib/session", () => ({
    requireAdmin: async () => {
        if (!admin.allowed) throw new Error("not admin");
        return { id: "user-1" };
    }
}));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: unknown) => void audits.push(event)
}));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => null }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));

const service = await import("@/lib/router/equipment/service");
const clients = await import("@/lib/router/equipment/clients/service");
const bulk = await import("@/lib/router/equipment/clients/bulk");
const actions = await import("@/app/(app)/router/clients/actions");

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

const run = (macs: string[], action: unknown, transport = router(), selfIp?: string) =>
    bulk.runBulk({ routerId: ROUTER_ID, macs, action }, transport, selfIp);

const OTHER = "AA:11:22:33:44:04";

describe("changing several devices at once", () => {
    it("bans them in one change, under one undo job", async () => {
        const transport = router();
        const result = await run([PC, OTHER], { type: "block", blocked: true }, transport);
        expect(result).toEqual({ done: [PC, OTHER], failed: [], wifiMissed: false });
        const sent = written(transport).map((one) => `${one.method} ${one.url.split("/rest")[1]}`);
        expect(sent).toEqual([
            "POST /execute",
            "PUT /ip/firewall/raw",
            "PUT /ip/firewall/raw",
            "DELETE /system/script/job/*5"
        ]);
    });

    it("leaves out what the network stands on and the operator's own device, with why", async () => {
        const transport = router();
        const result = await run(
            [PC, ROUTER_MAC, SERVER, OTHER, "AA:11:22:33:44:77"],
            { type: "block", blocked: true },
            transport,
            "10.99.20.21"
        );
        expect(result.done).toEqual([PC]);
        expect(result.failed.map((one) => [one.mac, one.code])).toEqual([
            [ROUTER_MAC, "clientProtected"],
            [SERVER, "clientProtected"],
            [OTHER, "clientSelf"],
            ["AA:11:22:33:44:77", "missing"]
        ]);
        expect(written(transport).filter((one) => one.method === "PUT")).toHaveLength(1);
    });

    it("never cuts off an access point, and writes nothing when all are refused", async () => {
        view.devices = [{ mac: OTHER.toLowerCase(), online: true, reading: null }];
        const transport = router();
        for (const action of [
            { type: "block", blocked: true },
            { type: "timeout", minutes: 5 }
        ]) {
            const result = await run([ROUTER_MAC, OTHER], action, transport);
            expect(result.done).toEqual([]);
            expect(result.failed.map((one) => one.code)).toEqual([
                "clientProtected",
                "clientProtected"
            ]);
        }
        expect(written(transport)).toEqual([]);
    });

    it("answers for every device when the router refuses the write", async () => {
        const transport = fx.replay(
            fx.on("GET", "/rest/ip/dhcp-server/lease", { body: LEASES }),
            fx.on("GET", "/rest/ip/arp", { body: ARP }),
            fx.on("GET", "/rest/interface/bridge/host", { body: [] }),
            fx.on("GET", "/rest/ip/firewall/raw", { body: [] }),
            fx.on("GET", "/rest/queue/simple", { body: [] }),
            fx.on("GET", "/rest/ip/firewall/address-list", { body: [] }),
            fx.on("GET", "/rest/system/scheduler", { body: [] }),
            // No undo job can be started: nothing is changed.
            fx.on("POST", "/rest/execute", { body: {} })
        );
        const result = await run([PC, OTHER, ROUTER_MAC], { type: "block", blocked: true }, transport);
        expect(result.done).toEqual([]);
        expect(result.failed.map((one) => one.code)).toEqual([
            "clientProtected",
            "rejected",
            "rejected"
        ]);
    });

    it("forgets only what is gone for good", async () => {
        const result = await run([PC], { type: "forget" });
        expect(result.failed[0]!.code).toBe("clientOnline");
    });

    it("refuses an input that is not valid", async () => {
        await expect(run([], { type: "kick" })).rejects.toThrow();
        await expect(run(["nope"], { type: "kick" })).rejects.toThrow();
        await expect(run([PC], { type: "erase" })).rejects.toThrow();
        const many = Array.from({ length: 5001 }, () => PC);
        await expect(run(many, { type: "kick" })).rejects.toThrow();
    });

    it("exports the picked devices as CSV", async () => {
        const csv = await bulk.exportClients({ routerId: ROUTER_ID, macs: [PC] }, router());
        const lines = csv.trim().split("\r\n");
        expect(lines).toHaveLength(2);
        expect(lines[1]).toContain(`"${PC}","10.99.20.20"`);
    });
});

describe("the bulk action", () => {
    const input = { routerId: ROUTER_ID, macs: [PC], action: { type: "block", blocked: true } };

    it("is an administrator's alone", async () => {
        admin.allowed = false;
        await expect(actions.bulkClientsAction(input)).rejects.toThrow("not admin");
        await expect(actions.exportClientsAction(input)).rejects.toThrow("not admin");
        await expect(actions.selectableClientsAction(ROUTER_ID, {})).rejects.toThrow("not admin");
        await expect(actions.bulkJobAction(ROUTER_ID)).rejects.toThrow("not admin");
        expect(audits).toEqual([]);
        admin.allowed = true;
    });

    it("answers a bad input in words, changing nothing", async () => {
        expect(await actions.bulkClientsAction({ ...input, macs: [] })).toHaveProperty("error");
        expect(audits).toEqual([]);
    });

    it("runs a very large selection on, for its starter to ask about", async () => {
        const jobs = await import("@/lib/router/equipment/clients/bulk-jobs");
        const id = jobs.startJob("a", async () => ({ done: [PC], failed: [], wifiMissed: false }));
        expect(jobs.jobState("b", id)).toBeNull();
        await Promise.resolve();
        await Promise.resolve();
        expect(jobs.jobState("a", id)).toMatchObject({ state: "done" });
    });
});
