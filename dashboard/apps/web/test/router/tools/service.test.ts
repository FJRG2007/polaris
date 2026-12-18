/**
 * The router tools against a recorded RouterOS: the request each one sends
 * (menu, fields, bounds) and the rows it hands back. No hardware is involved.
 */

import * as fx from "../equipment/fixtures/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();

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
vi.mock("@/lib/router/equipment/clients/service", () => ({
    readClients: async () => ({
        clients: [
            { name: "Laptop", ips: ["10.0.0.20"], ip6: [] },
            { name: "", ips: ["10.0.0.21"], ip6: [] }
        ]
    })
}));

const service = await import("@/lib/router/equipment/service");
const tools = await import("@/lib/router/tools/service");

const PIN = Array.from({ length: 32 }, () => "AB").join(":");

async function keptRouter(): Promise<string> {
    const transport = fx.replay(
        fx.on("GET", "/rest/system/resource", { body: fx.ROS_RESOURCE }),
        fx.on("GET", "/rest/interface", { body: fx.ROS_INTERFACES }),
        fx.on("GET", "/rest/ip/address", { body: fx.ROS_ADDRESSES }),
        fx.on("GET", "/rest/ip/route", { body: fx.ROS_ROUTES }),
        fx.on("GET", "/rest/ip/dhcp-client", { body: fx.ROS_DHCP_CLIENTS })
    );
    const item = await service.addEquipment(
        {
            kind: "routeros",
            name: "Core router",
            host: "10.0.0.1",
            port: null,
            scheme: "https",
            username: "admin",
            password: "pass",
            site: "",
            fingerprint: PIN
        },
        transport
    );
    return item.id;
}

function body(transport: { sent: { body?: string }[] }, index = -1): Record<string, string> {
    return JSON.parse(transport.sent.at(index)?.body ?? "{}");
}

let id: string;
beforeEach(async () => {
    settings.clear();
    id = await keptRouter();
});

describe("ping", () => {
    it("asks /tool/ping for the bounded count from the chosen interface", async () => {
        const transport = fx.replay(
            fx.on("POST", "/rest/tool/ping", {
                body: [
                    {
                        seq: "0",
                        host: "10.0.0.9",
                        ttl: "64",
                        size: "56",
                        time: "2ms",
                        sent: "1",
                        received: "1",
                        "packet-loss": "0"
                    }
                ]
            })
        );
        const result = await tools.runPing(
            {
                routerId: id,
                target: "example.test",
                count: 1,
                source: { kind: "interface", name: "ether1" }
            },
            { transport }
        );
        expect(transport.sent[0]?.url).toContain("/rest/tool/ping");
        expect(body(transport)).toEqual({
            address: "example.test",
            count: "1",
            interface: "ether1"
        });
        expect(result.summary).toMatchObject({ sent: 1, received: 1, avgMs: 2 });
    });

    it("sends a source address as src-address and refuses a target that is not one", async () => {
        const transport = fx.replay(fx.on("POST", "/rest/tool/ping", { body: [] }));
        await tools.runPing(
            {
                routerId: id,
                target: "10.0.0.9",
                count: 2,
                source: { kind: "address", address: "10.0.0.1" }
            },
            { transport }
        );
        expect(body(transport)).toMatchObject({ "src-address": "10.0.0.1" });
        await expect(
            tools.runPing({ routerId: id, target: "x; /system reset", count: 2 }, { transport })
        ).rejects.toThrow();
        await expect(
            tools.runPing({ routerId: id, target: "10.0.0.9", count: 99 }, { transport })
        ).rejects.toThrow();
        expect(transport.sent).toHaveLength(1);
    });

    it("surfaces the router's refusal", async () => {
        const transport = fx.replay(
            fx.on("POST", "/rest/tool/ping", {
                status: 400,
                body: {
                    error: 400,
                    message: "Bad Request",
                    detail: "input does not match any value of interface"
                }
            })
        );
        await expect(
            tools.runPing({ routerId: id, target: "10.0.0.9", count: 1 }, { transport })
        ).rejects.toMatchObject({ code: "rejected" });
    });
});

describe("traceroute", () => {
    it("sends the hop and timeout bounds and returns the last pass", async () => {
        const transport = fx.replay(
            fx.on("POST", "/rest/tool/traceroute", {
                body: [
                    { ".section": "0", address: "10.0.0.2", loss: "0%", sent: "1", last: "1" },
                    {
                        ".section": "1",
                        address: "10.0.0.2",
                        loss: "0%",
                        sent: "1",
                        last: "2",
                        avg: "2",
                        best: "2",
                        worst: "2"
                    }
                ]
            })
        );
        const hops = await tools.runTraceroute(
            { routerId: id, target: "example.test", count: 1, maxHops: 12, timeoutMs: 1000 },
            { transport }
        );
        expect(body(transport)).toEqual({
            address: "example.test",
            count: "1",
            "max-hops": "12",
            timeout: "1000ms"
        });
        expect(hops).toHaveLength(1);
        expect(hops[0]?.lastMs).toBe(2);
    });

    it("refuses a run that could outlast the request", async () => {
        const transport = fx.replay();
        await expect(
            tools.runTraceroute(
                { routerId: id, target: "10.0.0.9", count: 3, maxHops: 30, timeoutMs: 1000 },
                { transport }
            )
        ).rejects.toThrow();
        expect(transport.sent).toHaveLength(0);
    });
});

describe("torch", () => {
    it("asks for the duration and names the clients it knows", async () => {
        const transport = fx.replay(
            fx.on("POST", "/rest/tool/torch", {
                body: [
                    {
                        "src-address": "10.0.0.20",
                        "dst-address": "203.0.113.5",
                        "ip-protocol": "tcp",
                        tx: "100",
                        rx: "900"
                    }
                ]
            })
        );
        const rows = await tools.runTorch(
            { routerId: id, interface: "bridge", seconds: 5 },
            { transport }
        );
        expect(body(transport)).toMatchObject({ interface: "bridge", duration: "5s" });
        expect(rows[0]).toMatchObject({ srcName: "Laptop", dstName: null });
    });

    it("refuses a duration over its cap", async () => {
        await expect(
            tools.runTorch(
                { routerId: id, interface: "bridge", seconds: 60 },
                { transport: fx.replay() }
            )
        ).rejects.toThrow();
    });
});

describe("traffic and graphing", () => {
    it("reads each interface once", async () => {
        const transport = fx.replay(
            fx.on("POST", "/rest/interface/monitor-traffic", {
                body: [
                    { name: "ether1", "rx-bits-per-second": "1000", "tx-bits-per-second": "2000" }
                ]
            })
        );
        const rows = await tools.readTraffic(
            { routerId: id, interfaces: ["ether1"] },
            { transport }
        );
        expect(body(transport)).toEqual({ interface: "ether1", once: "" });
        expect(rows[0]).toMatchObject({ rxBps: 1000, txBps: 2000 });
    });

    it("reports graphing off, then turns it on once", async () => {
        let entries: object[] = [];
        const transport = fx.replay(
            (request) =>
                request.method === "GET" && request.url.includes("/rest/tool/graphing/interface")
                    ? { body: entries }
                    : undefined,
            (request) => {
                if (request.method !== "PUT") return undefined;
                const entry = {
                    ".id": `*${entries.length + 1}`,
                    interface: "all",
                    disabled: "false"
                };
                entries = [...entries, entry];
                return { body: entry };
            }
        );
        expect(await tools.readGraphing(id, { transport })).toEqual({
            enabled: false,
            interfaces: []
        });
        expect(await tools.enableGraphing(id, { transport })).toMatchObject({ enabled: true });
        const added = () => transport.sent.filter((one) => one.method === "PUT");
        expect(added().map((one) => JSON.parse(String(one.body))["allow-address"])).toEqual([
            "10.0.0.0/8",
            "172.16.0.0/12",
            "192.168.0.0/16"
        ]);
        await tools.enableGraphing(id, { transport });
        expect(added()).toHaveLength(3);
    });
});

describe("wake on LAN", () => {
    it("sends the magic packet for a normalized MAC out of the named interface", async () => {
        const transport = fx.replay(fx.on("POST", "/rest/tool/wol", { body: [] }));
        await tools.wakeDevice(
            { routerId: id, mac: "02:00:00:00:00:0a", interface: "bridge" },
            { transport }
        );
        expect(body(transport)).toEqual({ mac: "02:00:00:00:00:0A", interface: "bridge" });
    });

    it("refuses a bad MAC before the router is asked", async () => {
        const transport = fx.replay();
        await expect(
            tools.wakeDevice(
                { routerId: id, mac: "02:00:00:00:00", interface: "bridge" },
                { transport }
            )
        ).rejects.toThrow();
        expect(transport.sent).toHaveLength(0);
    });
});

describe("sources", () => {
    it("lists the interfaces and addresses a probe can leave from", async () => {
        const transport = fx.replay(
            fx.on("GET", "/rest/interface", { body: fx.ROS_INTERFACES }),
            fx.on("GET", "/rest/ip/address", { body: fx.ROS_ADDRESSES })
        );
        const sources = await tools.readSources(id, { transport });
        expect(sources.interfaces.length).toBeGreaterThan(0);
        expect(sources.addresses.every((one) => !one.address.includes("/"))).toBe(true);
    });
});
