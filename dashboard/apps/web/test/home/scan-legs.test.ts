/**
 * The local scans of Places look through every network Polaris holds a leg on,
 * not only the server's own. The host API is replaced: the server is at
 * 192.0.2.5 and holds a leg at 10.20.0.2/24 (host.networkLegs.legNetworks).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

let lan: string | null = "192.0.2.5";
let legs: Array<{ network: string; address: string; vlan: number; name: string | null }> = [];

vi.mock("@polaris/app-host", () => ({
    host: {
        hostAddress: { getHostLanIp: async () => lan },
        networkLegs: { legNetworks: async () => legs }
    }
}));

const scanned: string[][] = [];
let daemonLegs: Array<{ vlan: number; name: string; address: string; prefix: number }> = [];
vi.mock("@polaris/hostd-client", () => ({
    HostdClient: class {
        async networkLegs() {
            return { parent: "br0", mac: null, legs: daemonLegs };
        }
    }
}));

vi.mock("@/lib/router/equipment/service", () => ({
    storedEquipment: async () => [{ id: "r1", kind: "routeros" }]
}));

vi.mock("@/lib/router/equipment/network-service", () => ({
    storedPlan: async () => ({
        networks: [{ vlan: 20, cidr: "10.20.0.0/24", name: "Lights" }]
    })
}));

vi.mock("@polaris-app/places/src/lib/integrations/gree-api", async (original) => ({
    ...(await original<object>()),
    scanGree: async (targets: string[]) => {
        scanned.push([...targets]);
        return targets.includes("10.20.0.40")
            ? [{ address: "10.20.0.40", mac: "aabbcc112233", name: "Upstairs", model: "gree" }]
            : [];
    }
}));

const unit = await import("@polaris-app/places/src/lib/integrations/lan-unit");
const gree = await import("@polaris-app/places/src/lib/drivers/gree-local");
const { networkCidr, legNetworks } = await import("@/lib/router/equipment/leg-service");

beforeEach(() => {
    lan = "192.0.2.5";
    legs = [{ network: "10.20.0.0/24", address: "10.20.0.2", vlan: 20, name: "Lights" }];
    scanned.length = 0;
});

describe("the addresses a scan looks through", () => {
    it("are the server's own /24 and every leg's network, without the server's own addresses", async () => {
        const targets = await unit.subnetTargets();
        expect(targets).toContain("192.0.2.40");
        expect(targets).toContain("10.20.0.40");
        expect(targets).not.toContain("192.0.2.5");
        expect(targets).not.toContain("10.20.0.2");
        expect(targets).toHaveLength(253 + 253);
    });

    it("are the legs alone where the server's LAN address is not known", async () => {
        lan = null;
        expect(await unit.subnetTargets()).toHaveLength(253);
    });

    it("are the own network alone where there are no legs", async () => {
        legs = [];
        expect(await unit.subnetTargets()).toHaveLength(253);
    });

    it("look through only the /24 around the server's own address on a wider leg", async () => {
        legs = [
            { network: "10.30.0.0/22", address: "10.30.1.2", vlan: 30, name: null },
            { network: "172.16.0.0/16", address: "172.16.5.2", vlan: 40, name: null }
        ];
        const targets = await unit.subnetTargets();
        expect(targets).toContain("10.30.1.40");
        expect(targets).not.toContain("10.30.2.40");
        expect(targets).toContain("172.16.5.40");
        expect(targets).not.toContain("172.16.6.40");
        expect(targets).toHaveLength(253 * 3);
    });

    it("say which leg an address is on, and nothing for the own network", async () => {
        const networkOf = await unit.legNetworkLookup();
        expect(networkOf("10.20.0.40")).toEqual({ cidr: "10.20.0.0/24", vlan: 20, name: "Lights" });
        expect(networkOf("192.0.2.40")).toBeNull();
        expect(networkOf("10.20.1.40")).toBeNull();
    });
});

describe("the network a leg is on", () => {
    it("is its address masked by its prefix", () => {
        expect(networkCidr("10.20.0.2", 24)).toBe("10.20.0.0/24");
        expect(networkCidr("172.16.37.9", 20)).toBe("172.16.32.0/20");
        expect(networkCidr("nope", 24)).toBeNull();
        expect(networkCidr("10.20.0.2", 0)).toBeNull();
    });
});

describe("the legs the host reports", () => {
    it("carry the name the router's plan gives their network, else none", async () => {
        daemonLegs = [
            { vlan: 20, name: "plg20", address: "10.20.0.2", prefix: 24 },
            { vlan: 30, name: "plg30", address: "10.30.0.2", prefix: 24 }
        ];
        expect(await legNetworks()).toEqual([
            { network: "10.20.0.0/24", address: "10.20.0.2", vlan: 20, name: "Lights" },
            { network: "10.30.0.0/24", address: "10.30.0.2", vlan: 30, name: null }
        ]);
    });
});

describe("Gree", () => {
    it("finds an air conditioner on another network by scanning that network too", async () => {
        const found = await gree.greeLocalDriver.discover!();
        expect(scanned[0]).toContain("10.20.0.40");
        expect(found).toEqual([
            expect.objectContaining({ name: "Upstairs", address: "10.20.0.40" })
        ]);
    });
});
