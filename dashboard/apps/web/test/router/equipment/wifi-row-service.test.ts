/**
 * Sending everyone on one Wi-Fi network away, and telling where the operator is
 * connected: the network's own record on the controller is switched off and on,
 * nothing else is touched, and the network is never left off. Fakes only.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { blankNetwork, type NetworkPlan } from "@/lib/router/equipment/networks";

const ROUTER = "0b6f1c0e-5a3d-4c1e-9d7a-000000000001";
const calls: string[] = [];
let failFirst = false;
let ip: string | undefined;
let plan: NetworkPlan;
let map: Record<string, { network: string; wlan?: string }> = {};

const wifiNetwork = (id: string, enabled: boolean) => ({
    ...blankNetwork(null, true),
    id,
    name: id,
    wifi: { ...blankNetwork(null, true).wifi!, ssid: id, enabled }
});

vi.mock("@/lib/request-context", () => ({ clientIp: async () => ip }));
vi.mock("@/lib/router/equipment/network-service", () => ({
    storedPlan: async () => plan,
    readUnifiMap: async () => map,
    holdingRouter: async (_id: string, run: () => Promise<unknown>) => run()
}));
vi.mock("@/lib/router/equipment/service", async () => {
    const actual = await vi.importActual<typeof import("@/lib/router/equipment/service")>(
        "@/lib/router/equipment/service"
    );
    return {
        ...actual,
        findEquipment: async () => ({ id: ROUTER, kind: "routeros" }),
        storedEquipment: async () => [{ id: "ctl1", kind: "unifi" }],
        controllerOf: () => ({
            update: async (_collection: string, id: string, body: { enabled: boolean }) => {
                calls.push(`${id}:${body.enabled}`);
                if (failFirst && body.enabled === false) throw new Error("controller down");
                return [];
            }
        })
    };
});

const { disconnectWifiNetwork, networksOfCaller } = await import(
    "@/lib/router/equipment/wifi-row-service"
);

beforeEach(() => {
    calls.length = 0;
    failFirst = false;
    ip = undefined;
    map = { home: { network: "n1", wlan: "w1" }, guest: { network: "n2", wlan: "w2" } };
    plan = {
        bridge: "bridge",
        trunkPorts: [],
        serverPort: null,
        networks: [wifiNetwork("home", true), wifiNetwork("guest", true), wifiNetwork("off", false)]
    };
});

describe("disconnecting a network", () => {
    it("switches only that network's record off and on again", async () => {
        await expect(disconnectWifiNetwork({ routerId: ROUTER, networkId: "home" })).resolves.toBe(1);
        expect(calls).toEqual(["w1:false", "w1:true"]);
    });

    it("never leaves the network off when the first call fails", async () => {
        failFirst = true;
        await expect(disconnectWifiNetwork({ routerId: ROUTER, networkId: "home" })).rejects.toThrow(
            "controller down"
        );
        expect(calls).toEqual(["w1:false", "w1:true"]);
    });

    it("refuses a network that is switched off, which switching on would broadcast", async () => {
        map.off = { network: "n3", wlan: "w3" };
        await expect(disconnectWifiNetwork({ routerId: ROUTER, networkId: "off" })).rejects.toMatchObject({
            code: "rejected"
        });
        expect(calls).toEqual([]);
    });

    it("refuses an unknown network and one no controller has", async () => {
        await expect(disconnectWifiNetwork({ routerId: ROUTER, networkId: "nope" })).rejects.toMatchObject({
            code: "missing"
        });
        map = {};
        await expect(disconnectWifiNetwork({ routerId: ROUTER, networkId: "home" })).rejects.toMatchObject({
            code: "rejected"
        });
    });

    it("refuses input that is not a router and a network id", async () => {
        await expect(disconnectWifiNetwork({ routerId: "x", networkId: "../home" })).rejects.toThrow();
        expect(calls).toEqual([]);
    });
});

describe("where the operator is connected", () => {
    it("names the networks whose subnet holds the caller's address", async () => {
        plan = {
            ...plan,
            networks: [
                { ...wifiNetwork("home", true), cidr: "10.10.0.0/24", gateway: "10.10.0.1" },
                { ...wifiNetwork("guest", true), cidr: "10.20.0.0/24", gateway: "10.20.0.1" }
            ]
        };
        ip = "10.20.0.57";
        await expect(networksOfCaller(ROUTER)).resolves.toEqual(["guest"]);
        ip = "203.0.113.9";
        await expect(networksOfCaller(ROUTER)).resolves.toEqual([]);
        ip = undefined;
        await expect(networksOfCaller(ROUTER)).resolves.toEqual([]);
    });
});
